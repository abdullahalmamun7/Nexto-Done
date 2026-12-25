import crypto from 'crypto';
import { type Express, type Request, type Response } from 'express';
import {
  createPurposeOAuthState,
  decryptPurposeToken,
  encryptPurposeToken,
  verifyPurposeOAuthState,
} from './cryptoSession.js';
import {
  createRateLimiter,
  getRequestHostCandidates,
  isAllowedAppOrigin,
  requireClientAttestation,
  safeServerError,
} from './securityMiddleware.js';

const VERCEL_TOKEN_PURPOSE = 'vercel-oauth-bundle-v1';
const VERCEL_STATE_PURPOSE = 'vercel-oauth-state-v1';

const VERCEL_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const VERCEL_DOMAIN_RE = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const VERCEL_ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const VERCEL_ID_RE = /^[a-zA-Z0-9._-]{3,128}$/;

const SKIP_PREFIXES = ['node_modules/', '.git/', '.next/', 'dist/'];
const MAX_DEPLOY_FILES = 150;
const MAX_SINGLE_FILE_BYTES = 800_000;
const MAX_TOTAL_DEPLOY_BYTES = 4_500_000;

const vercelRateLimit = createRateLimiter({
  keyPrefix: 'vercel-api',
  windowMs: 60 * 1000,
  max: 60,
});

const webhookRateLimit = createRateLimiter({
  keyPrefix: 'vercel-webhook',
  windowMs: 60 * 1000,
  max: 120,
});

interface SealedVercelBundle {
  accessToken: string;
  refreshToken?: string;
  expiresAt?: number;
  teamId?: string | null;
  configurationId?: string | null;
  authType: 'oauth' | 'pat';
}

interface RawBodyRequest extends Request {
  rawBody?: Buffer;
}

function readEnvCaseInsensitive(keys: string[]): string {
  for (const key of keys) {
    const direct = process.env[key];
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
  }
  const normalizedTargets = new Set(keys.map((k) => k.toLowerCase().replace(/[-_]/g, '')));
  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    const norm = k.toLowerCase().replace(/[-_]/g, '');
    if (normalizedTargets.has(norm) && v.trim()) {
      return v.trim();
    }
  }
  return '';
}

function getVercelClientId(): string {
  return readEnvCaseInsensitive(['VERCEL_CLIENT_ID', 'VERCEL_OAUTH_CLIENT_ID']);
}

function getVercelClientSecret(): string {
  return readEnvCaseInsensitive(['VERCEL_CLIENT_SECRET', 'VERCEL_OAUTH_CLIENT_SECRET']);
}

function getVercelIntegrationSlug(): string {
  return readEnvCaseInsensitive(['VERCEL_INTEGRATION_SLUG', 'VERCEL_APP_SLUG']);
}

function getCustomBaseDomain(): string {
  const raw = (process.env.VERCEL_CUSTOM_DOMAIN || '').trim().toLowerCase();
  const clean = raw.replace(/^https?:\/\//, '').replace(/^\*\./, '').split('/')[0];
  return VERCEL_DOMAIN_RE.test(clean) ? clean : '';
}

function isAllowedOrigin(origin: string, req?: Request): boolean {
  const hostCandidates = req ? getRequestHostCandidates(req) : [];
  return isAllowedAppOrigin(origin, hostCandidates);
}

function resolveBaseAppOrigin(req: Request): string {
  const explicitOrigin = typeof req.query.origin === 'string' ? req.query.origin : '';
  if (explicitOrigin && isAllowedOrigin(explicitOrigin, req)) {
    return new URL(explicitOrigin).origin;
  }
  if (process.env.APP_URL) {
    return process.env.APP_URL.replace(/\/+$/, '');
  }
  const rawForwardedHost = req.headers['x-forwarded-host'];
  const host =
    (typeof rawForwardedHost === 'string'
      ? rawForwardedHost.split(',')[0].trim()
      : req.get('host')) || '';
  if (host) {
    const protoHeader = req.headers['x-forwarded-proto'];
    const proto =
      typeof protoHeader === 'string'
        ? protoHeader.split(',')[0].trim()
        : req.protocol || 'https';
    const candidate = `${proto}://${host}`;
    if (isAllowedOrigin(candidate, req)) {
      return candidate;
    }
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}`;
  }
  return 'http://localhost:3000';
}

function resolveCallbackUrl(req: Request): string {
  const configured =
    process.env.VERCEL_CALLBACK_URL?.trim() || process.env.VERCEL_REDIRECT_URI?.trim();
  if (configured) {
    return configured.replace(/\/+$/, '');
  }
  return `${resolveBaseAppOrigin(req)}/api/vercel/callback`;
}

function sealVercelBundle(bundle: SealedVercelBundle): string {
  return encryptPurposeToken(VERCEL_TOKEN_PURPOSE, JSON.stringify(bundle));
}

function extractVercelBundle(req: Request): SealedVercelBundle | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const sealed = authHeader.slice(7).trim();
  if (!sealed) return null;
  const decrypted = decryptPurposeToken(VERCEL_TOKEN_PURPOSE, sealed);
  if (!decrypted) return null;
  try {
    const parsed = JSON.parse(decrypted) as Partial<SealedVercelBundle>;
    if (!parsed || typeof parsed.accessToken !== 'string' || !parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' ? parsed.refreshToken : undefined,
      expiresAt: typeof parsed.expiresAt === 'number' ? parsed.expiresAt : undefined,
      teamId: typeof parsed.teamId === 'string' ? parsed.teamId : null,
      configurationId: typeof parsed.configurationId === 'string' ? parsed.configurationId : null,
      authType: parsed.authType === 'pat' ? 'pat' : 'oauth',
    };
  } catch {
    return null;
  }
}

async function resolveActiveVercelSession(
  req: Request,
  res: Response,
): Promise<{ bundle: SealedVercelBundle; token: string } | null> {
  const bundle = extractVercelBundle(req);
  if (!bundle) return null;

  // Transparently refresh short-lived Vercel OAuth access tokens (1h lifetime)
  const shouldRefresh =
    bundle.authType === 'oauth' &&
    Boolean(bundle.refreshToken) &&
    typeof bundle.expiresAt === 'number' &&
    Date.now() >= bundle.expiresAt - 60_000;

  if (shouldRefresh && bundle.refreshToken) {
    const clientId = getVercelClientId();
    const clientSecret = getVercelClientSecret();
    if (clientId && clientSecret) {
      try {
        const refreshRes = await fetch('https://api.vercel.com/v2/oauth/access_token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: clientSecret,
            grant_type: 'refresh_token',
            refresh_token: bundle.refreshToken,
          }),
        });
        if (refreshRes.ok) {
          const data = (await refreshRes.json()) as {
            access_token?: string;
            refresh_token?: string;
            expires_in?: number;
          };
          if (data.access_token) {
            const refreshed: SealedVercelBundle = {
              ...bundle,
              accessToken: data.access_token,
              refreshToken: data.refresh_token || bundle.refreshToken,
              expiresAt:
                typeof data.expires_in === 'number'
                  ? Date.now() + data.expires_in * 1000
                  : Date.now() + 3600 * 1000,
            };
            res.setHeader('X-Nexto-Vercel-Token', sealVercelBundle(refreshed));
            res.setHeader('X-Nexto-Vercel-Expires-At', String(refreshed.expiresAt || ''));
            return { bundle: refreshed, token: refreshed.accessToken };
          }
        }
      } catch {
        // Proceed with existing token and let Vercel respond cleanly
      }
    }
  }

  return { bundle, token: bundle.accessToken };
}

function appendTeamParam(url: string, teamId?: string | null): string {
  const cleanTeam = teamId && VERCEL_ID_RE.test(teamId) ? teamId : '';
  if (!cleanTeam) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}teamId=${encodeURIComponent(cleanTeam)}`;
}

async function vercelFetch(
  path: string,
  token: string,
  init?: RequestInit,
  teamId?: string | null,
): Promise<globalThis.Response> {
  const url = appendTeamParam(`https://api.vercel.com${path}`, teamId);
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: 'application/json',
    'User-Agent': 'Nexto-Code-IDE',
    ...(init?.headers as Record<string, string> | undefined),
  };
  return fetch(url, { ...init, headers });
}

function sanitizeWorkspacePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized || normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  const clean = segments.join('/');
  if (SKIP_PREFIXES.some((p) => clean.startsWith(p) || clean.includes(`/${p}`))) {
    return null;
  }
  return clean;
}

function normalizeProjectSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/\.vercel\.app$/i, '')
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63);
}

function normalizeDomainInput(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//i, '')
    .split('/')[0]
    .split(':')[0]
    .replace(/\.$/, '');
}

function detectFrameworkFromFiles(files: Record<string, string>): {
  framework: string | null;
  buildCommand: string | null;
  outputDirectory: string | null;
} {
  const pkgRaw = files['package.json'];
  if (!pkgRaw) {
    return { framework: null, buildCommand: null, outputDirectory: null };
  }
  try {
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      scripts?: Record<string, string>;
    };
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    if (deps.next) {
      return { framework: 'nextjs', buildCommand: null, outputDirectory: null };
    }
    if (deps.vite) {
      return { framework: 'vite', buildCommand: null, outputDirectory: null };
    }
    if (deps['react-scripts']) {
      return { framework: 'create-react-app', buildCommand: null, outputDirectory: null };
    }
    if (deps.astro) {
      return { framework: 'astro', buildCommand: null, outputDirectory: null };
    }
    if (pkg.scripts?.build) {
      return { framework: null, buildCommand: 'npm run build', outputDirectory: 'dist' };
    }
  } catch {
    // ignore malformed package.json
  }
  return { framework: null, buildCommand: null, outputDirectory: null };
}

function parseVercelErrorMessage(data: unknown, fallback: string): string {
  if (data && typeof data === 'object') {
    const d = data as { error?: { message?: string } | string; message?: string };
    if (typeof d.error === 'string' && d.error.trim()) return d.error;
    if (d.error && typeof d.error === 'object' && typeof d.error.message === 'string') {
      return d.error.message;
    }
    if (typeof d.message === 'string' && d.message.trim()) return d.message;
  }
  return fallback;
}

function renderPopupHtml(
  payload: Record<string, unknown>,
  messageText: string,
  targetOrigin?: string,
): string {
  const safeJson = JSON.stringify(payload).replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const safeTargetOrigin = JSON.stringify(targetOrigin || '').replace(/</g, '\\u003c').replace(/>/g, '\\u003e');
  const escapedText = messageText
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Nexto Code - Vercel Connect</title></head>
  <body style="font-family:system-ui,sans-serif;background:#0b0f19;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
    <div>
      <p style="font-size:16px;font-weight:600;margin-bottom:8px;">${escapedText}</p>
      <p style="font-size:13px;color:#94a3b8;">This window will close automatically.</p>
    </div>
    <script>
      (function () {
        var data = ${safeJson};
        var explicitOrigin = ${safeTargetOrigin};
        var postOrigin = explicitOrigin || window.location.origin;
        if (window.opener) {
          window.opener.postMessage(data, postOrigin);
          setTimeout(function () { window.close(); }, 350);
        } else {
          window.location.href = '/';
        }
      })();
    </script>
  </body>
</html>`;
}

function readRequestedTeamId(req: Request, fallbackTeamId?: string | null): string | null {
  const fromQuery = typeof req.query.teamId === 'string' ? req.query.teamId.trim() : '';
  const fromBody = typeof req.body?.teamId === 'string' ? req.body.teamId.trim() : '';
  const candidate = fromBody || fromQuery || '';
  if (candidate === 'personal') return null;
  if (candidate && VERCEL_ID_RE.test(candidate)) return candidate;
  return fallbackTeamId && VERCEL_ID_RE.test(fallbackTeamId) ? fallbackTeamId : null;
}

export function registerVercelRoutes(app: Express) {
  app.get('/api/vercel/config', vercelRateLimit, (req: Request, res: Response) => {
    const base = resolveBaseAppOrigin(req);
    const callbackUrl = resolveCallbackUrl(req);
    const clientId = getVercelClientId();
    const clientSecret = getVercelClientSecret();
    const slug = getVercelIntegrationSlug();
    const customBaseDomain = getCustomBaseDomain();
    const isMarketplaceIntegration = clientId.startsWith('oac_');

    res.json({
      clientId,
      slug,
      isMarketplaceIntegration,
      needsSlug: Boolean(isMarketplaceIntegration && !slug),
      oauthReady: Boolean(clientId && clientSecret && (!isMarketplaceIntegration || slug)),
      oauthMode: slug
        ? 'integration'
        : clientId && clientSecret && !isMarketplaceIntegration
          ? 'oauth'
          : 'needs_slug',
      callbackUrl,
      webhookUrl: `${base}/api/vercel/webhook`,
      configureUrl: `${base}/vercel/configure`,
      importUrl: `${base}/vercel/import`,
      customBaseDomain: customBaseDomain || null,
    });
  });

  app.get('/api/vercel/auth/url', vercelRateLimit, (req: Request, res: Response) => {
    const clientId = getVercelClientId();
    const clientSecret = getVercelClientSecret();
    const envSlug = getVercelIntegrationSlug();
    const rawQuerySlug = typeof req.query.slug === 'string' ? req.query.slug.trim().toLowerCase() : '';
    const validQuerySlug = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/.test(rawQuerySlug)
      ? rawQuerySlug
      : '';
    const slug = envSlug || validQuerySlug;
    const isMarketplaceIntegration = clientId.startsWith('oac_');

    if (!clientId || !clientSecret) {
      res.status(400).json({
        error: 'VERCEL_OAUTH_NOT_CONFIGURED',
        message:
          'Add VERCEL_CLIENT_ID and VERCEL_CLIENT_SECRET in your server Environment Variables first.',
      });
      return;
    }

    if (isMarketplaceIntegration && !slug) {
      res.status(400).json({
        error: 'VERCEL_SLUG_REQUIRED',
        needsSlug: true,
        message:
          'Your Vercel Client ID is an Integration Console app (oac_...). Enter its URL Slug below (from vercel.com/integrations/<slug>) or set VERCEL_INTEGRATION_SLUG in Environment Variables.',
      });
      return;
    }

    const redirectUri = resolveCallbackUrl(req);
    const explicitOrigin = typeof req.query.origin === 'string' ? req.query.origin : '';
    const openerOrigin =
      explicitOrigin && isAllowedOrigin(explicitOrigin, req)
        ? new URL(explicitOrigin).origin
        : new URL(redirectUri).origin;

    const state = createPurposeOAuthState(VERCEL_STATE_PURPOSE, {
      redirectUri,
      openerOrigin,
    });

    // Marketplace Integrations (oac_... or slug provided) MUST use /integrations/<slug>/new
    // to avoid Vercel's "App Not Available" error on /oauth/authorize.
    const authUrl = slug
      ? `https://vercel.com/integrations/${encodeURIComponent(slug)}/new?state=${encodeURIComponent(state)}`
      : `https://vercel.com/oauth/authorize?${new URLSearchParams({
          client_id: clientId,
          redirect_uri: redirectUri,
          response_type: 'code',
          state,
        }).toString()}`;

    res.json({ url: authUrl, redirectUri, mode: slug ? 'integration' : 'oauth', slug });
  });

  const oauthCallbackHandler = async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    const state = typeof req.query.state === 'string' ? req.query.state.trim() : '';
    const teamId = typeof req.query.teamId === 'string' ? req.query.teamId.trim() : null;
    const configurationId =
      typeof req.query.configurationId === 'string' ? req.query.configurationId.trim() : null;
    const oauthError =
      typeof req.query.error_description === 'string'
        ? req.query.error_description
        : typeof req.query.error === 'string'
          ? req.query.error
          : '';

    const verifiedState = state ? verifyPurposeOAuthState(VERCEL_STATE_PURPOSE, state) : null;
    const verifiedTargetOrigin =
      verifiedState?.openerOrigin && isAllowedOrigin(verifiedState.openerOrigin, req)
        ? verifiedState.openerOrigin
        : undefined;

    if (oauthError) {
      res.status(400).send(
        renderPopupHtml(
          { type: 'VERCEL_OAUTH_ERROR', error: oauthError },
          `Vercel connection cancelled: ${oauthError}`,
          verifiedTargetOrigin,
        ),
      );
      return;
    }

    if (!code || !verifiedState) {
      res.status(400).send(
        renderPopupHtml(
          { type: 'VERCEL_OAUTH_ERROR', error: 'Invalid or expired OAuth state.' },
          'Authentication failed: invalid or expired session state.',
          verifiedTargetOrigin,
        ),
      );
      return;
    }

    const clientId = getVercelClientId();
    const clientSecret = getVercelClientSecret();
    if (!clientId || !clientSecret) {
      res.status(500).send(
        renderPopupHtml(
          { type: 'VERCEL_OAUTH_ERROR', error: 'Vercel OAuth credentials are missing on the server.' },
          'Server is missing VERCEL_CLIENT_ID or VERCEL_CLIENT_SECRET.',
          verifiedTargetOrigin,
        ),
      );
      return;
    }

    try {
      const tokenRes = await fetch('https://api.vercel.com/v2/oauth/access_token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          code,
          redirect_uri: verifiedState.redirectUri,
        }),
      });

      const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
        team_id?: string | null;
        installation_id?: string | null;
        error?: string;
        error_description?: string;
      };

      if (!tokenRes.ok || !tokenJson.access_token) {
        const msg =
          tokenJson.error_description ||
          tokenJson.error ||
          'Failed to exchange Vercel authorization code.';
        res.status(400).send(
          renderPopupHtml({ type: 'VERCEL_OAUTH_ERROR', error: msg }, msg, verifiedTargetOrigin),
        );
        return;
      }

      const resolvedTeamId = tokenJson.team_id || teamId || null;
      const resolvedConfigId = tokenJson.installation_id || configurationId || null;
      const expiresAt =
        typeof tokenJson.expires_in === 'number'
          ? Date.now() + tokenJson.expires_in * 1000
          : null;

      const userRes = await vercelFetch('/v2/user', tokenJson.access_token, undefined, resolvedTeamId);
      if (!userRes.ok) {
        res.status(400).send(
          renderPopupHtml(
            { type: 'VERCEL_OAUTH_ERROR', error: 'Could not load Vercel account profile.' },
            'Could not load Vercel account profile.',
            verifiedTargetOrigin,
          ),
        );
        return;
      }

      const userJson = (await userRes.json()) as {
        user?: {
          id?: string;
          username?: string;
          name?: string | null;
          email?: string | null;
          avatar?: string | null;
        };
      };
      const user = userJson.user;
      if (!user?.id || !user.username) {
        res.status(400).send(
          renderPopupHtml(
            { type: 'VERCEL_OAUTH_ERROR', error: 'Incomplete Vercel profile returned.' },
            'Incomplete Vercel profile returned.',
            verifiedTargetOrigin,
          ),
        );
        return;
      }

      const sessionToken = sealVercelBundle({
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
        expiresAt: expiresAt ?? undefined,
        teamId: resolvedTeamId,
        configurationId: resolvedConfigId,
        authType: 'oauth',
      });

      res.send(
        renderPopupHtml(
          {
            type: 'VERCEL_OAUTH_SUCCESS',
            account: {
              id: user.id,
              username: user.username,
              name: user.name || null,
              email: user.email || null,
              avatarUrl: user.avatar ? `https://vercel.com/api/www/avatar/${encodeURIComponent(user.avatar)}?s=64` : null,
              authType: 'oauth',
              teamId: resolvedTeamId,
              configurationId: resolvedConfigId,
              expiresAt,
              sessionToken,
            },
          },
          `Connected Vercel as @${user.username}`,
          verifiedTargetOrigin,
        ),
      );
    } catch (err) {
      const msg = safeServerError(err, 'Vercel OAuth connection error.');
      res.status(500).send(
        renderPopupHtml({ type: 'VERCEL_OAUTH_ERROR', error: msg }, msg, verifiedTargetOrigin),
      );
    }
  };

  app.get(
    ['/api/vercel/callback', '/api/vercel/callback/'],
    vercelRateLimit,
    oauthCallbackHandler,
  );

  // Connect via Personal Access Token (stored encrypted as AES-256-GCM bundle in sessionStorage only)
  app.post('/api/vercel/pat', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    const teamIdRaw = typeof req.body?.teamId === 'string' ? req.body.teamId.trim() : '';
    const teamId = teamIdRaw && VERCEL_ID_RE.test(teamIdRaw) ? teamIdRaw : null;

    if (!token || token.length < 16 || token.length > 512) {
      res.status(400).json({ error: 'Please provide a valid Vercel Access Token.' });
      return;
    }

    try {
      const userRes = await vercelFetch('/v2/user', token, undefined, teamId);
      if (!userRes.ok) {
        const errData = await userRes.json().catch(() => ({}));
        res.status(401).json({
          error: parseVercelErrorMessage(errData, 'Invalid Vercel token or insufficient scopes.'),
        });
        return;
      }

      const userJson = (await userRes.json()) as {
        user?: {
          id?: string;
          username?: string;
          name?: string | null;
          email?: string | null;
          avatar?: string | null;
        };
      };
      const user = userJson.user;
      if (!user?.id || !user.username) {
        res.status(400).json({ error: 'Could not read Vercel user profile.' });
        return;
      }

      const sessionToken = sealVercelBundle({
        accessToken: token,
        teamId,
        authType: 'pat',
      });

      res.json({
        account: {
          id: user.id,
          username: user.username,
          name: user.name || null,
          email: user.email || null,
          avatarUrl: user.avatar ? `https://vercel.com/api/www/avatar/${encodeURIComponent(user.avatar)}?s=64` : null,
          authType: 'pat',
          teamId,
          configurationId: null,
          expiresAt: null,
          sessionToken,
        },
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to verify Vercel token.') });
    }
  });

  // Vercel Integration Webhook Receiver (verifies HMAC-SHA1 x-vercel-signature when secret is set)
  app.post('/api/vercel/webhook', webhookRateLimit, (req: RawBodyRequest, res: Response) => {
    const clientSecret = getVercelClientSecret();
    const signature = typeof req.headers['x-vercel-signature'] === 'string'
      ? req.headers['x-vercel-signature'].trim()
      : '';

    if (clientSecret) {
      const rawBuf = req.rawBody ?? Buffer.from(JSON.stringify(req.body ?? {}), 'utf8');
      const expected = crypto.createHmac('sha1', clientSecret).update(rawBuf).digest('hex');
      const actualBuf = Buffer.from(signature);
      const expectedBuf = Buffer.from(expected);
      if (!signature || actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
        res.status(401).json({ error: 'Invalid webhook signature.' });
        return;
      }
    }

    const eventType = typeof req.body?.type === 'string' ? req.body.type : 'unknown';
    res.status(200).json({ received: true, type: eventType });
  });

  // List Teams
  app.get('/api/vercel/teams', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }

    try {
      const teamsRes = await vercelFetch('/v2/teams?limit=50', session.token);
      if (!teamsRes.ok) {
        const err = await teamsRes.json().catch(() => ({}));
        res.status(teamsRes.status).json({ error: parseVercelErrorMessage(err, 'Failed to load Vercel teams.') });
        return;
      }
      const data = (await teamsRes.json()) as {
        teams?: Array<{ id: string; slug: string; name: string; avatar?: string | null }>;
      };
      res.json({
        teams: (data.teams || []).map((t) => ({
          id: t.id,
          slug: t.slug,
          name: t.name,
          avatar: t.avatar ? `https://vercel.com/api/www/avatar/${encodeURIComponent(t.avatar)}?s=48` : null,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to load teams.') });
    }
  });

  // List Projects
  app.get('/api/vercel/projects', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    try {
      const projRes = await vercelFetch('/v9/projects?limit=100', session.token, undefined, teamId);
      if (!projRes.ok) {
        const err = await projRes.json().catch(() => ({}));
        res.status(projRes.status).json({ error: parseVercelErrorMessage(err, 'Failed to load Vercel projects.') });
        return;
      }
      const data = (await projRes.json()) as {
        projects?: Array<{
          id: string;
          name: string;
          framework?: string | null;
          updatedAt?: number;
          latestDeployments?: Array<{ url?: string; alias?: string[] }>;
          targets?: { production?: { url?: string; alias?: string[] } };
        }>;
      };

      res.json({
        projects: (data.projects || []).map((p) => {
          const prodAlias = p.targets?.production?.alias?.[0];
          const prodUrl = prodAlias
            ? `https://${prodAlias}`
            : p.targets?.production?.url
              ? `https://${p.targets.production.url}`
              : null;
          const latest = p.latestDeployments?.[0]?.url
            ? `https://${p.latestDeployments[0].url}`
            : null;
          return {
            id: p.id,
            name: p.name,
            framework: p.framework || null,
            productionDomain: prodAlias || null,
            latestUrl: prodUrl || latest,
            updatedAt: p.updatedAt,
          };
        }),
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to fetch projects.') });
    }
  });

  // Check .vercel.app subdomain / project name availability
  app.get('/api/vercel/check-subdomain', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const rawName = typeof req.query.name === 'string' ? req.query.name : '';
    const slug = normalizeProjectSlug(rawName);
    const customBase = getCustomBaseDomain();

    if (!slug || !VERCEL_SLUG_RE.test(slug)) {
      res.status(400).json({
        status: 'invalid',
        slug,
        message: 'Use lowercase letters, numbers, and single hyphens (2–63 chars, no leading/trailing hyphen).',
      });
      return;
    }

    const session = await resolveActiveVercelSession(req, res);
    const teamId = readRequestedTeamId(req, session?.bundle.teamId);
    const candidateVercelUrl = `https://${slug}.vercel.app`;
    const candidateCustomDomain = customBase ? `${slug}.${customBase}` : null;

    // 1. Check if already owned in user's Vercel account
    if (session) {
      try {
        const ownRes = await vercelFetch(
          `/v9/projects/${encodeURIComponent(slug)}`,
          session.token,
          undefined,
          teamId,
        );
        if (ownRes.ok) {
          const proj = (await ownRes.json()) as { id: string; name: string };
          res.json({
            status: 'owned',
            available: true,
            slug,
            projectId: proj.id,
            url: candidateVercelUrl,
            customDomain: candidateCustomDomain,
            message: `Already belongs to your Vercel account (${slug}.vercel.app). Redeploying will update this project.`,
          });
          return;
        }
      } catch {
        // continue to public check
      }
    }

    // 2. Probe strict validated https://<slug>.vercel.app to detect already-claimed names
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const probeRes = await fetch(candidateVercelUrl, {
        method: 'HEAD',
        redirect: 'manual',
        signal: controller.signal,
      }).finally(() => clearTimeout(timeout));

      const xVercelError = (probeRes.headers.get('x-vercel-error') || '').toUpperCase();
      if (probeRes.status === 404 && xVercelError === 'DEPLOYMENT_NOT_FOUND') {
        res.json({
          status: 'available',
          available: true,
          slug,
          url: candidateVercelUrl,
          customDomain: candidateCustomDomain,
          message: `${slug}.vercel.app appears available!`,
        });
        return;
      }

      if (probeRes.status >= 200 && probeRes.status < 500 && xVercelError !== 'DEPLOYMENT_NOT_FOUND') {
        res.json({
          status: 'taken',
          available: false,
          slug,
          url: candidateVercelUrl,
          customDomain: candidateCustomDomain,
          message: `${slug}.vercel.app is already taken by another deployment. Try adding a suffix or word.`,
        });
        return;
      }
    } catch {
      // Network timeout or blocked outbound probe — report uncertain so user can still try deploying
    }

    res.json({
      status: 'unknown',
      available: true,
      slug,
      url: candidateVercelUrl,
      customDomain: candidateCustomDomain,
      message: `Could not confirm ${slug}.vercel.app right now—Vercel will verify it on deploy.`,
    });
  });

  // Deploy workspace files directly to Vercel
  app.post('/api/vercel/deploy', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Connect your Vercel account first.' });
      return;
    }

    const rawName = typeof req.body?.projectName === 'string' ? req.body.projectName : '';
    const projectSlug = normalizeProjectSlug(rawName);
    const target = req.body?.target === 'preview' ? 'preview' : 'production';
    const rawFiles = req.body?.files as Record<string, unknown> | undefined;
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectSlug || !VERCEL_SLUG_RE.test(projectSlug)) {
      res.status(400).json({ error: 'Enter a valid project / subdomain name (lowercase letters, numbers, hyphens).' });
      return;
    }
    if (!rawFiles || typeof rawFiles !== 'object' || Object.keys(rawFiles).length === 0) {
      res.status(400).json({ error: 'Workspace has no files to deploy.' });
      return;
    }

    const cleanFilesMap: Record<string, string> = {};
    const vercelFiles: Array<{ file: string; data: string; encoding: 'utf-8' }> = [];
    let totalBytes = 0;

    for (const [rawPath, rawContent] of Object.entries(rawFiles)) {
      if (vercelFiles.length >= MAX_DEPLOY_FILES) break;
      if (typeof rawContent !== 'string') continue;
      const safePath = sanitizeWorkspacePath(rawPath);
      if (!safePath) continue;
      const byteLen = Buffer.byteLength(rawContent, 'utf8');
      if (byteLen > MAX_SINGLE_FILE_BYTES || totalBytes + byteLen > MAX_TOTAL_DEPLOY_BYTES) {
        continue;
      }
      totalBytes += byteLen;
      cleanFilesMap[safePath] = rawContent;
      vercelFiles.push({
        file: safePath,
        data: rawContent,
        encoding: 'utf-8',
      });
    }

    if (vercelFiles.length === 0) {
      res.status(400).json({ error: 'No valid deployable files found in workspace.' });
      return;
    }

    const detected = detectFrameworkFromFiles(cleanFilesMap);

    try {
      const payload: Record<string, unknown> = {
        name: projectSlug,
        files: vercelFiles,
        target,
        projectSettings: {
          framework: detected.framework,
          ...(detected.buildCommand ? { buildCommand: detected.buildCommand } : {}),
          ...(detected.outputDirectory ? { outputDirectory: detected.outputDirectory } : {}),
        },
      };

      const deployRes = await vercelFetch(
        '/v13/deployments?skipAutoDetectionConfirmation=1',
        session.token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
        teamId,
      );

      const deployData = (await deployRes.json().catch(() => ({}))) as {
        id?: string;
        url?: string;
        name?: string;
        readyState?: string;
        status?: string;
        inspectorUrl?: string;
        projectId?: string;
        createdAt?: number;
        alias?: string[];
        error?: { message?: string };
      };

      if (!deployRes.ok || !deployData.id) {
        res.status(deployRes.status || 400).json({
          error: parseVercelErrorMessage(deployData, 'Vercel deployment failed.'),
        });
        return;
      }

      const deploymentUrl = deployData.url ? `https://${deployData.url}` : `https://${projectSlug}.vercel.app`;
      res.json({
        deployment: {
          id: deployData.id,
          url: deploymentUrl,
          name: deployData.name || projectSlug,
          state: deployData.readyState || deployData.status || 'QUEUED',
          target,
          inspectorUrl: deployData.inspectorUrl || null,
          createdAt: deployData.createdAt || Date.now(),
          aliases: deployData.alias || [],
        },
        project: {
          id: deployData.projectId || projectSlug,
          name: projectSlug,
          teamId,
          productionUrl: `https://${projectSlug}.vercel.app`,
          lastDeploymentId: deployData.id,
          lastDeployedAt: Date.now(),
        },
        filesUploaded: vercelFiles.length,
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Vercel deployment request failed.') });
    }
  });

  // Poll deployment status
  app.get('/api/vercel/deployment', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }

    const deploymentId = typeof req.query.id === 'string' ? req.query.id.trim() : '';
    if (!deploymentId || !VERCEL_ID_RE.test(deploymentId)) {
      res.status(400).json({ error: 'Invalid deployment ID.' });
      return;
    }
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    try {
      const statusRes = await vercelFetch(
        `/v13/deployments/${encodeURIComponent(deploymentId)}`,
        session.token,
        undefined,
        teamId,
      );
      const data = (await statusRes.json().catch(() => ({}))) as {
        id?: string;
        url?: string;
        name?: string;
        readyState?: string;
        target?: string | null;
        inspectorUrl?: string | null;
        createdAt?: number;
        ready?: number;
        alias?: string[];
        errorMessage?: string;
      };
      if (!statusRes.ok) {
        res.status(statusRes.status).json({ error: parseVercelErrorMessage(data, 'Could not fetch deployment status.') });
        return;
      }
      res.json({
        deployment: {
          id: data.id || deploymentId,
          url: data.url ? `https://${data.url}` : '',
          name: data.name || '',
          state: data.readyState || 'UNKNOWN',
          target: data.target || null,
          inspectorUrl: data.inspectorUrl || null,
          createdAt: data.createdAt,
          readyAt: data.ready,
          aliases: data.alias || [],
          errorMessage: data.errorMessage || null,
        },
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to check deployment status.') });
    }
  });

  // List Environment Variables
  app.get('/api/vercel/env', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    if (!projectId || !VERCEL_ID_RE.test(projectId)) {
      res.status(400).json({ error: 'Valid project ID or name is required.' });
      return;
    }
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    try {
      const envRes = await vercelFetch(
        `/v9/projects/${encodeURIComponent(projectId)}/env`,
        session.token,
        undefined,
        teamId,
      );
      const data = (await envRes.json().catch(() => ({}))) as {
        envs?: Array<{
          id: string;
          key: string;
          value?: string;
          type: string;
          target?: Array<'production' | 'preview' | 'development'>;
          updatedAt?: number;
          createdAt?: number;
        }>;
      };
      if (!envRes.ok) {
        res.status(envRes.status).json({ error: parseVercelErrorMessage(data, 'Failed to load environment variables.') });
        return;
      }

      res.json({
        envs: (data.envs || []).map((e) => ({
          id: e.id,
          key: e.key,
          value: e.type === 'plain' ? e.value : undefined,
          type: e.type,
          target: e.target || ['production', 'preview', 'development'],
          updatedAt: e.updatedAt,
          createdAt: e.createdAt,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to load environment variables.') });
    }
  });

  // Add Environment Variable
  app.post('/api/vercel/env', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    const value = typeof req.body?.value === 'string' ? req.body.value : '';
    const rawTargets = Array.isArray(req.body?.target) ? req.body.target : ['production', 'preview', 'development'];
    const target = rawTargets.filter((t: unknown): t is 'production' | 'preview' | 'development' =>
      t === 'production' || t === 'preview' || t === 'development',
    );
    const type = req.body?.type === 'plain' ? 'plain' : 'encrypted';
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectId || !VERCEL_ID_RE.test(projectId)) {
      res.status(400).json({ error: 'Valid project ID or name is required.' });
      return;
    }
    if (!VERCEL_ENV_KEY_RE.test(key)) {
      res.status(400).json({ error: 'Variable name must start with a letter or underscore and use only letters, digits, and underscores.' });
      return;
    }
    if (target.length === 0) {
      res.status(400).json({ error: 'Select at least one target environment.' });
      return;
    }

    try {
      const envRes = await vercelFetch(
        `/v10/projects/${encodeURIComponent(projectId)}/env?upsert=true`,
        session.token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, value, type, target }),
        },
        teamId,
      );
      const data = await envRes.json().catch(() => ({}));
      if (!envRes.ok) {
        res.status(envRes.status).json({ error: parseVercelErrorMessage(data, 'Failed to save environment variable.') });
        return;
      }
      res.json({ ok: true, env: data });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to save environment variable.') });
    }
  });

  // Update Environment Variable (e.g., change API key value directly from Nexto Code)
  app.patch('/api/vercel/env', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const envId = typeof req.body?.envId === 'string' ? req.body.envId.trim() : '';
    const value = typeof req.body?.value === 'string' ? req.body.value : undefined;
    const rawTargets = Array.isArray(req.body?.target) ? req.body.target : undefined;
    const target = rawTargets
      ? rawTargets.filter((t: unknown): t is 'production' | 'preview' | 'development' =>
          t === 'production' || t === 'preview' || t === 'development',
        )
      : undefined;
    const type = req.body?.type === 'plain' || req.body?.type === 'encrypted' ? req.body.type : undefined;
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectId || !VERCEL_ID_RE.test(projectId) || !envId || !VERCEL_ID_RE.test(envId)) {
      res.status(400).json({ error: 'Valid project ID and variable ID are required.' });
      return;
    }

    const patchBody: Record<string, unknown> = {};
    if (value !== undefined) patchBody.value = value;
    if (target && target.length > 0) patchBody.target = target;
    if (type) patchBody.type = type;

    try {
      const envRes = await vercelFetch(
        `/v9/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(envId)}`,
        session.token,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(patchBody),
        },
        teamId,
      );
      const data = await envRes.json().catch(() => ({}));
      if (!envRes.ok) {
        res.status(envRes.status).json({ error: parseVercelErrorMessage(data, 'Failed to update environment variable.') });
        return;
      }
      res.json({ ok: true, env: data });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to update environment variable.') });
    }
  });

  // Delete Environment Variable
  app.delete('/api/vercel/env', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    const envId = typeof req.query.envId === 'string' ? req.query.envId.trim() : '';
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectId || !VERCEL_ID_RE.test(projectId) || !envId || !VERCEL_ID_RE.test(envId)) {
      res.status(400).json({ error: 'Valid project ID and variable ID are required.' });
      return;
    }

    try {
      const envRes = await vercelFetch(
        `/v9/projects/${encodeURIComponent(projectId)}/env/${encodeURIComponent(envId)}`,
        session.token,
        { method: 'DELETE' },
        teamId,
      );
      if (!envRes.ok) {
        const err = await envRes.json().catch(() => ({}));
        res.status(envRes.status).json({ error: parseVercelErrorMessage(err, 'Failed to delete environment variable.') });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to delete environment variable.') });
    }
  });

  // List Custom Domains & Subdomains for a project
  app.get('/api/vercel/domains', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    if (!projectId || !VERCEL_ID_RE.test(projectId)) {
      res.status(400).json({ error: 'Valid project ID or name is required.' });
      return;
    }
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    try {
      const domRes = await vercelFetch(
        `/v9/projects/${encodeURIComponent(projectId)}/domains`,
        session.token,
        undefined,
        teamId,
      );
      const data = (await domRes.json().catch(() => ({}))) as {
        domains?: Array<{
          name: string;
          verified: boolean;
          apexName?: string;
          redirect?: string | null;
          verification?: Array<{ type: string; domain: string; value: string; reason?: string }>;
        }>;
      };
      if (!domRes.ok) {
        res.status(domRes.status).json({ error: parseVercelErrorMessage(data, 'Failed to load domains.') });
        return;
      }
      res.json({
        domains: (data.domains || []).map((d) => ({
          name: d.name,
          verified: Boolean(d.verified),
          apexName: d.apexName,
          redirect: d.redirect || null,
          verification: d.verification || [],
        })),
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to load domains.') });
    }
  });

  // Add Custom Domain / Subdomain to project
  app.post('/api/vercel/domains', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const rawDomain = typeof req.body?.domain === 'string' ? req.body.domain : '';
    const domain = normalizeDomainInput(rawDomain);
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectId || !VERCEL_ID_RE.test(projectId)) {
      res.status(400).json({ error: 'Valid project ID or name is required.' });
      return;
    }
    if (!VERCEL_DOMAIN_RE.test(domain)) {
      res.status(400).json({ error: 'Enter a valid domain or subdomain (e.g. app.example.com).' });
      return;
    }

    try {
      const addRes = await vercelFetch(
        `/v10/projects/${encodeURIComponent(projectId)}/domains`,
        session.token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: domain }),
        },
        teamId,
      );
      const data = await addRes.json().catch(() => ({}));
      if (!addRes.ok) {
        res.status(addRes.status).json({ error: parseVercelErrorMessage(data, 'Failed to attach domain.') });
        return;
      }
      res.json({ domain: data });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to attach domain.') });
    }
  });

  // Verify Custom Domain / Subdomain
  app.post('/api/vercel/domains/verify', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const domain = normalizeDomainInput(typeof req.body?.domain === 'string' ? req.body.domain : '');
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectId || !VERCEL_ID_RE.test(projectId) || !VERCEL_DOMAIN_RE.test(domain)) {
      res.status(400).json({ error: 'Valid project ID and domain are required.' });
      return;
    }

    try {
      const verifyRes = await vercelFetch(
        `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(domain)}/verify`,
        session.token,
        { method: 'POST' },
        teamId,
      );
      const data = await verifyRes.json().catch(() => ({}));
      if (!verifyRes.ok) {
        res.status(verifyRes.status).json({ error: parseVercelErrorMessage(data, 'Domain verification failed.') });
        return;
      }
      res.json({ domain: data });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Domain verification request failed.') });
    }
  });

  // Remove Custom Domain / Subdomain
  app.delete('/api/vercel/domains', vercelRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const session = await resolveActiveVercelSession(req, res);
    if (!session) {
      res.status(401).json({ error: 'Vercel account not connected.' });
      return;
    }
    const projectId = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
    const domain = normalizeDomainInput(typeof req.query.domain === 'string' ? req.query.domain : '');
    const teamId = readRequestedTeamId(req, session.bundle.teamId);

    if (!projectId || !VERCEL_ID_RE.test(projectId) || !VERCEL_DOMAIN_RE.test(domain)) {
      res.status(400).json({ error: 'Valid project ID and domain are required.' });
      return;
    }

    try {
      const delRes = await vercelFetch(
        `/v9/projects/${encodeURIComponent(projectId)}/domains/${encodeURIComponent(domain)}`,
        session.token,
        { method: 'DELETE' },
        teamId,
      );
      if (!delRes.ok) {
        const err = await delRes.json().catch(() => ({}));
        res.status(delRes.status).json({ error: parseVercelErrorMessage(err, 'Failed to remove domain.') });
        return;
      }
      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to remove domain.') });
    }
  });
}
