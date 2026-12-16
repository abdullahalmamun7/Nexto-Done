import { type Express, type Request, type Response } from 'express';
import crypto from 'crypto';
import { getPurposeKey } from './cryptoSession.js';
import {
  appendSecurityCookie,
  createRateLimiter,
  getNextSsoOrigin,
  isAllowedAppOrigin,
  isCrossSiteRequest,
  isHttpsRequest,
  isSameRequestOrigin,
  issueClientSeal,
  parseCookiesFromHeader,
  setClientSealCookie,
} from './securityMiddleware.js';

const DEFAULT_NEXT_SSO_URL = 'https://next-nexto.vercel.app';
const DEFAULT_PRODUCTION_ORIGIN = 'https://nexto-done.vercel.app';

export interface NextSsoUser {
  uid: string;
  username: string;
  name: string;
  email: string;
  avatar?: string;
}

const authRateLimit = createRateLimiter({
  keyPrefix: 'next-auth',
  windowMs: 5 * 60 * 1000,
  max: 35,
});

function getNextSsoUrl(): string {
  const raw = process.env.NEXT_SSO_URL || process.env.SSO_URL || DEFAULT_NEXT_SSO_URL;
  return raw.trim().replace(/\/$/, '');
}

function getNextSsoSecret(): string {
  const secret = process.env.NEXT_SSO_SECRET || process.env.SSO_SECRET || '';
  return secret.trim();
}

function resolveCallbackUrl(req: Request): string {
  const hostCandidates = [
    typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
      : '',
    (req.get('host') || '').toLowerCase(),
  ].filter(Boolean);

  const explicitOrigin = typeof req.query.origin === 'string' ? req.query.origin : '';
  if (explicitOrigin && isAllowedAppOrigin(explicitOrigin, hostCandidates)) {
    return `${explicitOrigin.replace(/\/$/, '')}/api/auth/next/callback`;
  }
  if (process.env.APP_URL && isAllowedAppOrigin(process.env.APP_URL, hostCandidates)) {
    return `${process.env.APP_URL.replace(/\/$/, '')}/api/auth/next/callback`;
  }
  if (hostCandidates[0]) {
    const proto = isHttpsRequest(req) ? 'https' : 'http';
    const candidate = `${proto}://${hostCandidates[0]}`;
    if (isAllowedAppOrigin(candidate, hostCandidates)) {
      return `${candidate}/api/auth/next/callback`;
    }
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}/api/auth/next/callback`;
  }
  return `${DEFAULT_PRODUCTION_ORIGIN}/api/auth/next/callback`;
}

function createSignedState(): string {
  const payload = Buffer.from(
    JSON.stringify({
      nonce: crypto.randomBytes(16).toString('hex'),
      ts: Date.now(),
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPurposeKey('next-sso-state'))
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function verifyState(state: string, cookieState?: string): boolean {
  if (!state || typeof state !== 'string') return false;

  if (cookieState) {
    const a = Buffer.from(state);
    const b = Buffer.from(cookieState);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return false;
    }
  }

  const parts = state.split('.');
  if (parts.length !== 2) return false;
  const [payloadB64, sigB64] = parts;
  const expectedSig = crypto
    .createHmac('sha256', getPurposeKey('next-sso-state'))
    .update(payloadB64)
    .digest('base64url');

  const sigBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return false;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
      ts?: number;
    };
    if (!parsed.ts || typeof parsed.ts !== 'number') return false;
    if (Date.now() - parsed.ts > 10 * 60 * 1000) return false;
    return true;
  } catch {
    return false;
  }
}

function encryptSession(user: NextSsoUser): string {
  const key = getPurposeKey('next-sso-session');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plaintext = JSON.stringify({
    ...user,
    ts: Date.now(),
  });
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64url');
}

function decryptSession(sealed: string): NextSsoUser | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const key = getPurposeKey('next-sso-session');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    const parsed = JSON.parse(decrypted.toString('utf8')) as Partial<NextSsoUser> & { ts?: number };
    if (!parsed.uid || !parsed.ts) return null;
    if (Date.now() - parsed.ts > 7 * 24 * 60 * 60 * 1000) return null;
    return {
      uid: String(parsed.uid),
      username: String(parsed.username || ''),
      name: String(parsed.name || ''),
      email: String(parsed.email || ''),
      ...(typeof parsed.avatar === 'string' && parsed.avatar.startsWith('https://')
        ? { avatar: parsed.avatar }
        : {}),
    };
  } catch {
    return null;
  }
}

/**
 * Verifies a standard HS256 JWT issued by Next (next-app) for Nexto AI (nexto-ai)
 * signed with NEXT_SSO_SECRET.
 */
function verifyHs256Jwt(token: string, secret: string): NextSsoUser {
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Invalid token format. Expected a standard HS256 JWT.');
  }

  const [headerB64, payloadB64, sigB64] = parts;

  let header: { alg?: string; typ?: string };
  try {
    header = JSON.parse(Buffer.from(headerB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed JWT header.');
  }

  if (header.alg !== 'HS256') {
    throw new Error('Unsupported token signing algorithm.');
  }

  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(`${headerB64}.${payloadB64}`)
    .digest('base64url');

  const actualBuf = Buffer.from(sigB64);
  const expectedBuf = Buffer.from(expectedSig);
  if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
    throw new Error('Token signature verification failed.');
  }

  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
  } catch {
    throw new Error('Malformed JWT payload.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== 'number' || nowSec >= payload.exp) {
    throw new Error('Authentication token has expired. Please sign in again.');
  }

  if (typeof payload.nbf === 'number' && nowSec < payload.nbf) {
    throw new Error('Authentication token is not active yet.');
  }

  if (payload.iss !== undefined && payload.iss !== 'next-app') {
    throw new Error('Invalid token issuer.');
  }

  if (payload.aud !== undefined) {
    const validAud = Array.isArray(payload.aud)
      ? payload.aud.includes('nexto-ai')
      : payload.aud === 'nexto-ai';
    if (!validAud) {
      throw new Error('Invalid token audience.');
    }
  }

  const uid = String(payload.uid || payload.sub || '').trim();
  const username = String(payload.username || '').trim();
  const name = String(payload.name || '').trim();
  const email = String(payload.email || '').trim();
  const rawAvatar = String(payload.avatar || payload.picture || payload.avatarUrl || '').trim();
  let avatar: string | undefined;
  if (rawAvatar) {
    try {
      const parsedAvatar = new URL(rawAvatar);
      if (parsedAvatar.protocol === 'https:') {
        avatar = parsedAvatar.toString();
      }
    } catch {
      // ignore invalid avatar URL
    }
  }

  if (!uid || (!username && !name)) {
    throw new Error('Token payload is missing required user profile fields.');
  }

  return {
    uid,
    username: username || name,
    name: name || username,
    email,
    ...(avatar ? { avatar } : {}),
  };
}

function renderCallbackHtml(
  payload: Record<string, unknown>,
  messageText: string,
  targetOrigin: string,
  errorRedirectQuery?: string,
): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const safeTargetOrigin = JSON.stringify(targetOrigin).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const escapedText = messageText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const fallbackHref = errorRedirectQuery ? `/?auth_error=${encodeURIComponent(errorRedirectQuery)}` : '/';
  const safeFallbackHref = JSON.stringify(fallbackHref).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const escapedHref = fallbackHref.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

  return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Nexto AI</title>
  </head>
  <body style="font-family:system-ui,-apple-system,sans-serif;background:#f8fafc;color:#0f172a;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
    <div style="background:#ffffff;border:1px solid #e2e8f0;border-radius:20px;padding:28px 24px;max-width:360px;width:100%;box-shadow:0 10px 30px rgba(15,23,42,0.06);">
      <p style="font-size:15px;font-weight:600;margin:0 0 8px 0;">${escapedText}</p>
      <p style="font-size:12px;color:#64748b;margin:0 0 16px 0;">Returning to Nexto...</p>
      <a href="${escapedHref}" style="display:inline-block;padding:8px 16px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:10px;font-size:13px;font-weight:600;">Continue</a>
    </div>
    <script>
      (function () {
        var data = ${safeJson};
        var targetOrigin = ${safeTargetOrigin};
        var fallbackHref = ${safeFallbackHref};
        try {
          if (window.parent && window.parent !== window.self) {
            window.parent.postMessage(data, targetOrigin);
          }
        } catch (e) {}
        try {
          window.location.replace(fallbackHref);
        } catch (e) {
          window.location.href = fallbackHref;
        }
      })();
    </script>
  </body>
</html>`;
}

export function registerNextAuthRoutes(app: Express) {
  app.get('/api/auth/next/url', authRateLimit, (req: Request, res: Response) => {
    if (isCrossSiteRequest(req) || !isSameRequestOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }
    try {
      const ssoUrl = getNextSsoUrl();
      const redirectUri = resolveCallbackUrl(req);
      const state = createSignedState();
      const isHttps = isHttpsRequest(req);

      appendSecurityCookie(res, 'next_sso_state', state, {
        maxAgeSec: 10 * 60,
        isHttps,
      });

      const params = new URLSearchParams({
        client_id: 'nexto-ai',
        redirect_uri: redirectUri,
        state,
      });

      const url = `${ssoUrl}/sso/authorize?${params.toString()}`;
      res.json({ url, redirectUri, state });
    } catch {
      res.status(500).json({ error: 'Failed to initiate Next sign-in.' });
    }
  });

  app.get('/api/auth/next/login', authRateLimit, (req: Request, res: Response) => {
    const ssoUrl = getNextSsoUrl();
    const redirectUri = resolveCallbackUrl(req);
    const state = createSignedState();
    const isHttps = isHttpsRequest(req);

    appendSecurityCookie(res, 'next_sso_state', state, {
      maxAgeSec: 10 * 60,
      isHttps,
    });

    const params = new URLSearchParams({
      client_id: 'nexto-ai',
      redirect_uri: redirectUri,
      state,
    });

    res.redirect(302, `${ssoUrl}/sso/authorize?${params.toString()}`);
  });

  app.get(['/api/auth/next/callback', '/api/auth/next/callback/'], authRateLimit, (req: Request, res: Response) => {
    const isHttps = isHttpsRequest(req);
    const cookies = parseCookiesFromHeader(req.headers.cookie);
    const cookieState = cookies['next_sso_state'];
    const ssoOrigin = getNextSsoOrigin();

    appendSecurityCookie(res, 'next_sso_state', '', { maxAgeSec: 0, isHttps });

    const authError =
      typeof req.query.error_description === 'string'
        ? req.query.error_description
        : typeof req.query.error === 'string'
          ? req.query.error
          : '';

    if (authError) {
      res.status(400).send(
        renderCallbackHtml(
          { type: 'NEXT_SSO_ERROR', error: authError },
          `Sign-in cancelled or failed: ${authError}`,
          ssoOrigin,
          authError,
        ),
      );
      return;
    }

    const secret = getNextSsoSecret();
    if (!secret) {
      const msg = 'Server is missing NEXT_SSO_SECRET configuration.';
      res.status(500).send(
        renderCallbackHtml({ type: 'NEXT_SSO_ERROR', error: msg }, msg, ssoOrigin, msg),
      );
      return;
    }

    const token = typeof req.query.token === 'string' ? req.query.token.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';

    if (!verifyState(state, cookieState)) {
      const msg = 'Invalid or expired authentication state. Please try again.';
      res.status(400).send(
        renderCallbackHtml({ type: 'NEXT_SSO_ERROR', error: msg }, msg, ssoOrigin, msg),
      );
      return;
    }

    if (!token) {
      const msg = 'Missing authentication token from Next.';
      res.status(400).send(
        renderCallbackHtml({ type: 'NEXT_SSO_ERROR', error: msg }, msg, ssoOrigin, msg),
      );
      return;
    }

    try {
      const user = verifyHs256Jwt(token, secret);
      const sessionToken = encryptSession(user);
      const clientSeal = issueClientSeal(req);

      appendSecurityCookie(res, 'nexto_sso_session', sessionToken, {
        maxAgeSec: 7 * 24 * 60 * 60,
        isHttps,
      });
      setClientSealCookie(res, clientSeal, isHttps);

      res.status(200).send(
        renderCallbackHtml(
          { type: 'NEXT_SSO_SUCCESS', user },
          `Signed in as @${user.username}`,
          ssoOrigin,
        ),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Authentication token verification failed.';
      res.status(401).send(
        renderCallbackHtml({ type: 'NEXT_SSO_ERROR', error: msg }, msg, ssoOrigin, msg),
      );
    }
  });

  // Direct token verification endpoint for embedded iframe parent-to-child SSO
  app.post('/api/auth/next/session', authRateLimit, (req: Request, res: Response) => {
    if (isCrossSiteRequest(req) || !isSameRequestOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }

    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token || token.length > 4096) {
      res.status(400).json({ error: 'Missing or invalid signed SSO token.' });
      return;
    }

    const secret = getNextSsoSecret();
    if (!secret) {
      res.status(500).json({ error: 'Server is missing NEXT_SSO_SECRET configuration.' });
      return;
    }

    try {
      const user = verifyHs256Jwt(token, secret);
      const sessionToken = encryptSession(user);
      const clientSeal = issueClientSeal(req);
      const isHttps = isHttpsRequest(req);

      appendSecurityCookie(res, 'nexto_sso_session', sessionToken, {
        maxAgeSec: 7 * 24 * 60 * 60,
        isHttps,
      });
      setClientSealCookie(res, clientSeal, isHttps);

      res.json({ user, sessionToken, clientSeal, ssoOrigin: getNextSsoOrigin() });
    } catch (err) {
      res.status(401).json({
        error: err instanceof Error ? err.message : 'Authentication token verification failed.',
      });
    }
  });

  app.get('/api/auth/me', (req: Request, res: Response) => {
    if (isCrossSiteRequest(req) || !isSameRequestOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }

    const ssoOrigin = getNextSsoOrigin();
    const isHttps = isHttpsRequest(req);
    const clientSeal = issueClientSeal(req);
    setClientSealCookie(res, clientSeal, isHttps);

    const cookies = parseCookiesFromHeader(req.headers.cookie);
    const cookieToken = cookies['nexto_sso_session'];
    const authHeader = typeof req.headers.authorization === 'string' ? req.headers.authorization : '';
    const bearerToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const sessionCookie = cookieToken || bearerToken;

    if (!sessionCookie) {
      res.status(401).json({ user: null, ssoOrigin, clientSeal, error: 'Not authenticated' });
      return;
    }

    const user = decryptSession(sessionCookie);
    if (!user) {
      res.status(401).json({ user: null, ssoOrigin, clientSeal, error: 'Session expired or invalid' });
      return;
    }

    res.json({ user, ssoOrigin, clientSeal });
  });

  app.post('/api/auth/logout', (req: Request, res: Response) => {
    if (isCrossSiteRequest(req) || !isSameRequestOrigin(req)) {
      res.status(403).json({ error: 'Invalid request origin.' });
      return;
    }

    const isHttps = isHttpsRequest(req);
    appendSecurityCookie(res, 'nexto_sso_session', '', { maxAgeSec: 0, isHttps });
    appendSecurityCookie(res, 'next_sso_state', '', { maxAgeSec: 0, isHttps });
    res.json({ ok: true });
  });
}
