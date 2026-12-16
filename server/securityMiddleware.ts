import crypto from 'crypto';
import type http from 'http';
import type { NextFunction, Request, Response } from 'express';
import { getPurposeKey } from './cryptoSession.js';

const DEFAULT_NEXT_SSO_ORIGIN = 'https://next-nexto.vercel.app';
const PRIMARY_PROD_HOSTNAME = 'nexto-done.vercel.app';
const CLIENT_SEAL_COOKIE = 'nexto_client_seal';
const CLIENT_SEAL_TTL_MS = 12 * 60 * 60 * 1000;

interface RateBucket {
  count: number;
  resetAt: number;
}

const rateBuckets = new Map<string, RateBucket>();

function pruneRateBuckets(now: number) {
  if (rateBuckets.size < 2000) return;
  for (const [k, v] of rateBuckets.entries()) {
    if (v.resetAt <= now) {
      rateBuckets.delete(k);
    }
  }
}

export function getNextSsoOrigin(): string {
  const raw = process.env.NEXT_SSO_URL || process.env.SSO_URL || DEFAULT_NEXT_SSO_ORIGIN;
  try {
    return new URL(raw.trim()).origin;
  } catch {
    return DEFAULT_NEXT_SSO_ORIGIN;
  }
}

export function isHttpsRequest(req: Request | http.IncomingMessage): boolean {
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0].trim().toLowerCase() === 'https';
  }
  if ('protocol' in req && req.protocol === 'https') return true;
  if ('secure' in req && Boolean(req.secure)) return true;
  return false;
}

export function getRequestHostCandidates(req: Request | http.IncomingMessage): string[] {
  const rawForwarded =
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
      : '';
  const rawHost =
    typeof req.headers.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
  return Array.from(new Set([rawForwarded, rawHost].filter(Boolean)));
}

export function parseCookiesFromHeader(cookieHeader?: string): Record<string, string> {
  if (!cookieHeader) return {};
  const result: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const name = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(val);
    } catch {
      result[name] = val;
    }
  }
  return result;
}

export function appendSecurityCookie(
  res: Response,
  name: string,
  value: string,
  options: { maxAgeSec: number; isHttps: boolean },
) {
  const attrs = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${options.maxAgeSec}`,
  ];
  if (options.isHttps) {
    attrs.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    attrs.push('SameSite=Lax');
  }
  const existing = res.getHeader('Set-Cookie');
  const nextCookie = attrs.join('; ');
  if (!existing) {
    res.setHeader('Set-Cookie', nextCookie);
  } else if (Array.isArray(existing)) {
    res.setHeader('Set-Cookie', [...existing, nextCookie]);
  } else {
    res.setHeader('Set-Cookie', [String(existing), nextCookie]);
  }
}

export function isAuthorizedNextoHost(hostname: string, serverHost?: string): boolean {
  const host = hostname.toLowerCase();
  if (!host) return false;

  // Allow exact primary production host and project preview deployments on Vercel
  if (host === PRIMARY_PROD_HOSTNAME || host.startsWith('nexto-done-') && host.endsWith('.vercel.app')) {
    return true;
  }

  // Allow configured Vercel deployment URLs or explicit APP_URL / ALLOWED_HOSTS
  if (process.env.VERCEL_URL) {
    const vercelHost = process.env.VERCEL_URL.toLowerCase().split(':')[0];
    if (host === vercelHost) return true;
  }
  if (process.env.VERCEL_PROJECT_PRODUCTION_URL) {
    const prodHost = process.env.VERCEL_PROJECT_PRODUCTION_URL.toLowerCase().split(':')[0];
    if (host === prodHost) return true;
  }
  if (process.env.ALLOWED_HOSTS) {
    const configured = process.env.ALLOWED_HOSTS.split(',')
      .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, '').split('/')[0].split(':')[0])
      .filter(Boolean);
    if (configured.includes(host)) return true;
  }
  if (process.env.APP_URL) {
    try {
      if (host === new URL(process.env.APP_URL).hostname.toLowerCase()) return true;
    } catch {
      // ignore invalid APP_URL
    }
  }

  // Allow current server hostname (when self-hosted on a configured domain)
  if (serverHost) {
    const cleanServerHost = serverHost.toLowerCase().split(':')[0];
    if (host === cleanServerHost) return true;
  }

  // Allow local development
  if (host === 'localhost' || host === '127.0.0.1') {
    return true;
  }

  // Allow Google Cloud Run / AI Studio preview ONLY when running on .run.app
  if (host.endsWith('.run.app')) {
    const runningOnRunApp =
      !serverHost || serverHost.toLowerCase().split(':')[0].endsWith('.run.app');
    return runningOnRunApp;
  }

  return false;
}

export function isAllowedAppOrigin(origin: string, serverHosts: string[] = []): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const originHostPort = u.host.toLowerCase();
    if (serverHosts.includes(originHostPort)) return true;
    return isAuthorizedNextoHost(u.hostname, serverHosts[0]);
  } catch {
    return false;
  }
}

export function isSameRequestOrigin(req: Request | http.IncomingMessage): boolean {
  const origin = req.headers.origin;
  const hostCandidates = getRequestHostCandidates(req);

  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return false;
    }
    if (hostCandidates.length === 0) return false;
    return hostCandidates.includes(originHost);
  }

  const referer = req.headers.referer;
  if (referer) {
    try {
      const refHost = new URL(referer).host.toLowerCase();
      if (hostCandidates.length > 0 && !hostCandidates.includes(refHost)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  return true;
}

export function isCrossSiteRequest(req: Request | http.IncomingMessage): boolean {
  const secFetchSite =
    typeof req.headers['sec-fetch-site'] === 'string'
      ? req.headers['sec-fetch-site'].trim().toLowerCase()
      : '';
  return secFetchSite === 'cross-site';
}

export function issueClientSeal(req: Request): string {
  const hosts = getRequestHostCandidates(req);
  const boundHost = hosts[0] || PRIMARY_PROD_HOSTNAME;
  const payload = Buffer.from(
    JSON.stringify({
      h: boundHost,
      n: crypto.randomBytes(12).toString('hex'),
      ts: Date.now(),
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPurposeKey('client-seal-v1'))
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

export function verifyClientSeal(seal: string, req: Request | http.IncomingMessage): boolean {
  try {
    if (!seal || typeof seal !== 'string') return false;
    const parts = seal.split('.');
    if (parts.length !== 2) return false;
    const [payloadB64, sigB64] = parts;
    const expectedSig = crypto
      .createHmac('sha256', getPurposeKey('client-seal-v1'))
      .update(payloadB64)
      .digest('base64url');

    const actualBuf = Buffer.from(sigB64);
    const expectedBuf = Buffer.from(expectedSig);
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
      return false;
    }

    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      h?: string;
      ts?: number;
    };
    if (!parsed.h || typeof parsed.ts !== 'number') return false;
    if (Date.now() - parsed.ts > CLIENT_SEAL_TTL_MS) return false;

    const requestHosts = getRequestHostCandidates(req);
    if (requestHosts.length > 0 && !requestHosts.includes(parsed.h.toLowerCase())) {
      return false;
    }

    return true;
  } catch {
    return false;
  }
}

export function setClientSealCookie(res: Response, seal: string, isHttps: boolean) {
  appendSecurityCookie(res, CLIENT_SEAL_COOKIE, seal, {
    maxAgeSec: Math.floor(CLIENT_SEAL_TTL_MS / 1000),
    isHttps,
  });
}

function hasValidSsoSession(req: Request | http.IncomingMessage): boolean {
  const cookies = parseCookiesFromHeader(req.headers.cookie);
  const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
  const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
  const raw = cookies['nexto_sso_session'] || bearerToken;
  if (!raw) return false;

  try {
    const rawBuf = Buffer.from(raw, 'base64url');
    if (rawBuf.length < 29) return false;
    const iv = rawBuf.subarray(0, 12);
    const authTag = rawBuf.subarray(12, 28);
    const ciphertext = rawBuf.subarray(28);
    const key = getPurposeKey('next-sso-session');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8')) as { uid?: string; ts?: number };
    if (!parsed.uid || !parsed.ts) return false;
    return Date.now() - parsed.ts <= 7 * 24 * 60 * 60 * 1000;
  } catch {
    return false;
  }
}

export function requireClientAttestation(req: Request, res: Response, next: NextFunction) {
  if (isCrossSiteRequest(req) || !isSameRequestOrigin(req)) {
    res.status(403).json({ error: 'Access denied for cross-site or untrusted origin.' });
    return;
  }

  const cookies = parseCookiesFromHeader(req.headers.cookie);
  const headerSeal =
    typeof req.headers['x-nexto-seal'] === 'string' ? req.headers['x-nexto-seal'].trim() : '';
  const cookieSeal = cookies[CLIENT_SEAL_COOKIE] || '';

  if (verifyClientSeal(cookieSeal, req) || verifyClientSeal(headerSeal, req) || hasValidSsoSession(req)) {
    next();
    return;
  }

  res.status(403).json({
    error: 'Missing or expired client attestation. Please reload Nexto and try again.',
  });
}

export function verifyWebSocketClient(req: http.IncomingMessage, sealQueryParam?: string): boolean {
  if (isCrossSiteRequest(req)) return false;

  const origin = req.headers.origin;
  const hosts = getRequestHostCandidates(req);
  if (!origin) return false;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    if (hosts.length === 0 || !hosts.includes(originHost)) {
      return false;
    }
  } catch {
    return false;
  }

  const cookies = parseCookiesFromHeader(req.headers.cookie);
  const cookieSeal = cookies[CLIENT_SEAL_COOKIE] || '';
  if (
    verifyClientSeal(cookieSeal, req) ||
    (sealQueryParam ? verifyClientSeal(sealQueryParam, req) : false) ||
    hasValidSsoSession(req)
  ) {
    return true;
  }

  return false;
}

export function createRateLimiter(options: {
  keyPrefix: string;
  windowMs: number;
  max: number;
}) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    pruneRateBuckets(now);

    const forwardedFor =
      typeof req.headers['x-forwarded-for'] === 'string'
        ? req.headers['x-forwarded-for'].split(',')[0].trim()
        : '';
    const clientIp = forwardedFor || req.ip || req.socket.remoteAddress || 'unknown';
    const key = `${options.keyPrefix}:${clientIp}`;

    const existing = rateBuckets.get(key);
    if (!existing || existing.resetAt <= now) {
      rateBuckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.max) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many requests. Please slow down and try again shortly.',
      });
      return;
    }

    existing.count += 1;
    next();
  };
}

export function applySecurityHeaders(req: Request, res: Response, next: NextFunction) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');

  if (isHttpsRequest(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }

  const hosts = getRequestHostCandidates(req);
  const isRunApp = hosts.some((h) => h.split(':')[0].endsWith('.run.app'));
  const isLocal = hosts.some((h) => {
    const hn = h.split(':')[0];
    return hn === 'localhost' || hn === '127.0.0.1';
  });
  const ssoOrigin = getNextSsoOrigin();

  const frameAncestors =
    isRunApp || isLocal
      ? `'self' ${ssoOrigin} https://aistudio.google.com https://*.google.com https://*.usercontent.goog https://*.run.app http://localhost:* http://127.0.0.1:*`
      : `'self' ${ssoOrigin}`;

  res.setHeader(
    'Content-Security-Policy',
    `frame-ancestors ${frameAncestors}; object-src 'none'; base-uri 'self'`,
  );

  next();
}

export function safeServerError(err: unknown, fallbackMessage: string): string {
  if (err instanceof Error) {
    // Only surface safe explicit configuration / user validation messages, never raw stack/internal dumps
    if (err.message.includes('is not configured')) {
      return err.message;
    }
  }
  return fallbackMessage;
}
