import { type Express, type Request, type Response } from 'express';
import { createOAuthState, decryptToken, encryptToken, verifyOAuthState } from './cryptoSession.js';
import {
  createRateLimiter,
  getRequestHostCandidates,
  isAllowedAppOrigin,
  requireClientAttestation,
  safeServerError,
} from './securityMiddleware.js';

const githubRateLimit = createRateLimiter({
  keyPrefix: 'github-api',
  windowMs: 60 * 1000,
  max: 60,
});

const GITHUB_CLIENT_ID_FALLBACK = 'Ov23liOJduMkCIWU262G';
const GITHUB_OWNER_RE = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/;
const GITHUB_REPO_RE = /^[a-zA-Z0-9._-]{1,100}$/;
const GITHUB_BRANCH_RE = /^[a-zA-Z0-9._/-]{1,120}$/;

const SKIP_DIRS = ['node_modules/', '.git/', 'dist/', 'build/', '.next/', '__pycache__/'];
const BINARY_EXTS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'bmp', 'tiff',
  'woff', 'woff2', 'ttf', 'eot', 'otf',
  'mp3', 'wav', 'ogg', 'mp4', 'webm', 'mov',
  'zip', 'tar', 'gz', 'rar', '7z', 'pdf', 'glb', 'gltf', 'bin', 'exe', 'dll', 'so', 'dylib',
  'lockb',
]);

function getGitHubClientId(): string {
  const env = process.env;
  const matchKey = Object.keys(env).find((k) => {
    const norm = k.toLowerCase().replace(/[-_]/g, '');
    return norm === 'githubclientid' || norm === 'clientid';
  });
  const val = matchKey && env[matchKey] ? env[matchKey]!.trim() : '';
  return val || GITHUB_CLIENT_ID_FALLBACK;
}

function getGitHubClientSecret(): string {
  const env = process.env;
  const matchKey = Object.keys(env).find((k) => {
    const norm = k.toLowerCase().replace(/[-_]/g, '');
    return (
      norm === 'githubclientsecret' ||
      norm === 'clientsecret' ||
      norm === 'clientsecrets' ||
      norm === 'githubsecret'
    );
  });
  return matchKey && env[matchKey] ? env[matchKey]!.trim() : '';
}

function isAllowedOrigin(origin: string, req?: Request): boolean {
  const hostCandidates = req ? getRequestHostCandidates(req) : [];
  return isAllowedAppOrigin(origin, hostCandidates);
}

function resolveCallbackUrl(req: Request): string {
  const configuredCallback =
    process.env.GITHUB_CALLBACK_URL?.trim() || process.env.GITHUB_REDIRECT_URI?.trim();
  if (configuredCallback) {
    return configuredCallback.replace(/\/$/, '');
  }
  const explicitOrigin = typeof req.query.origin === 'string' ? req.query.origin : '';
  if (explicitOrigin && isAllowedOrigin(explicitOrigin, req)) {
    return `${explicitOrigin.replace(/\/$/, '')}/api/github/callback`;
  }
  if (process.env.APP_URL) {
    return `${process.env.APP_URL.replace(/\/$/, '')}/api/github/callback`;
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
      return `${candidate}/api/github/callback`;
    }
  }
  if (process.env.VERCEL_URL) {
    return `https://${process.env.VERCEL_URL}/api/github/callback`;
  }
  return `http://localhost:3000/api/github/callback`;
}

function extractGitHubToken(req: Request): string | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
  const sealed = authHeader.slice(7).trim();
  if (!sealed) return null;
  return decryptToken(sealed);
}

async function githubFetch(url: string, token?: string | null, init?: RequestInit) {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Nexto-Code-IDE',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(init?.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return fetch(url, { ...init, headers });
}

function sanitizeWorkspacePath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '').trim();
  if (!normalized || normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return null;
  return segments.join('/');
}

function isSkippableRepoFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (SKIP_DIRS.some((dir) => lower.startsWith(dir) || lower.includes(`/${dir}`))) {
    return true;
  }
  const ext = lower.split('.').pop() || '';
  if (BINARY_EXTS.has(ext)) return true;
  return false;
}

function parseOwnerRepo(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim();
  const urlMatch = trimmed.match(/github\.com\/([^/\s]+)\/([^/\s?#]+)/i);
  const rawOwner = urlMatch ? urlMatch[1] : trimmed.split('/')[0];
  const rawRepo = urlMatch ? urlMatch[2].replace(/\.git$/i, '') : trimmed.split('/')[1]?.replace(/\.git$/i, '');
  if (!rawOwner || !rawRepo) return null;
  if (!GITHUB_OWNER_RE.test(rawOwner) || !GITHUB_REPO_RE.test(rawRepo)) return null;
  return { owner: rawOwner, repo: rawRepo };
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
  <head><meta charset="utf-8" /><title>Nexto Code - GitHub Auth</title></head>
  <body style="font-family:system-ui,sans-serif;background:#0f172a;color:#f8fafc;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">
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

export function registerGitHubRoutes(app: Express) {
  app.get('/api/github/config', githubRateLimit, (req: Request, res: Response) => {
    const callbackUrl = resolveCallbackUrl(req);
    const appUrl = process.env.APP_URL?.replace(/\/$/, '');
    res.json({
      clientId: getGitHubClientId(),
      oauthReady: Boolean(getGitHubClientSecret()),
      callbackUrl,
      appCallbackUrl: appUrl ? `${appUrl}/api/github/callback` : callbackUrl,
    });
  });

  app.get('/api/github/auth/url', githubRateLimit, (req: Request, res: Response) => {
    const clientSecret = getGitHubClientSecret();
    if (!clientSecret) {
      res.status(400).json({
        error: 'GITHUB_CLIENT_SECRET_MISSING',
        message:
          'GitHub OAuth is configured on your deployed Vercel site. To connect in this AI Studio preview, simply paste your GitHub Token in the box above (or add GITHUB_CLIENT_SECRET in AI Studio Settings > Secrets).',
      });
      return;
    }

    const redirectUri = resolveCallbackUrl(req);
    const explicitOrigin = typeof req.query.origin === 'string' ? req.query.origin : '';
    const openerOrigin =
      explicitOrigin && isAllowedOrigin(explicitOrigin, req)
        ? new URL(explicitOrigin).origin
        : new URL(redirectUri).origin;
    const state = createOAuthState({ redirectUri, openerOrigin });
    const switchAccount = req.query.switchAccount === 'true';

    const params = new URLSearchParams({
      client_id: getGitHubClientId(),
      redirect_uri: redirectUri,
      scope: 'repo read:user user:email',
      state,
      allow_signup: 'true',
    });

    if (switchAccount) {
      params.set('prompt', 'select_account');
    }

    const url = `https://github.com/login/oauth/authorize?${params.toString()}`;
    res.json({ url, redirectUri });
  });

  const oauthCallbackHandler = async (req: Request, res: Response) => {
    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error_description === 'string'
      ? req.query.error_description
      : typeof req.query.error === 'string'
        ? req.query.error
        : '';

    const verifiedState = state ? verifyOAuthState(state) : null;
    const verifiedTargetOrigin =
      verifiedState?.openerOrigin && isAllowedOrigin(verifiedState.openerOrigin, req)
        ? verifiedState.openerOrigin
        : undefined;

    if (oauthError) {
      res.status(400).send(
        renderPopupHtml(
          { type: 'GITHUB_OAUTH_ERROR', error: oauthError },
          `GitHub sign-in cancelled or failed: ${oauthError}`,
          verifiedTargetOrigin,
        ),
      );
      return;
    }

    if (!code || !verifiedState) {
      res.status(400).send(
        renderPopupHtml(
          { type: 'GITHUB_OAUTH_ERROR', error: 'Invalid or expired OAuth state.' },
          'Authentication failed: invalid or expired session state.',
          verifiedTargetOrigin,
        ),
      );
      return;
    }

    const clientSecret = getGitHubClientSecret();
    if (!clientSecret) {
      res.status(500).send(
        renderPopupHtml(
          { type: 'GITHUB_OAUTH_ERROR', error: 'GITHUB_CLIENT_SECRET is not set on the server.' },
          'Server is missing GITHUB_CLIENT_SECRET.',
          verifiedTargetOrigin,
        ),
      );
      return;
    }

    try {
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: getGitHubClientId(),
          client_secret: clientSecret,
          code,
          redirect_uri: verifiedState.redirectUri,
        }),
      });

      const tokenJson = (await tokenRes.json()) as {
        access_token?: string;
        error?: string;
        error_description?: string;
      };

      if (!tokenRes.ok || !tokenJson.access_token) {
        const msg = tokenJson.error_description || tokenJson.error || 'Failed to exchange code for token.';
        res.status(400).send(
          renderPopupHtml({ type: 'GITHUB_OAUTH_ERROR', error: msg }, msg, verifiedTargetOrigin),
        );
        return;
      }

      const userRes = await githubFetch('https://api.github.com/user', tokenJson.access_token);
      if (!userRes.ok) {
        res.status(400).send(
          renderPopupHtml(
            { type: 'GITHUB_OAUTH_ERROR', error: 'Could not load GitHub profile.' },
            'Could not load GitHub profile.',
            verifiedTargetOrigin,
          ),
        );
        return;
      }

      const user = (await userRes.json()) as {
        id: number;
        login: string;
        name: string | null;
        avatar_url: string;
        html_url: string;
      };

      const sessionToken = encryptToken(tokenJson.access_token);
      res.send(
        renderPopupHtml(
          {
            type: 'GITHUB_OAUTH_SUCCESS',
            account: {
              id: user.id,
              login: user.login,
              name: user.name,
              avatarUrl: user.avatar_url,
              htmlUrl: user.html_url,
              authType: 'oauth',
              sessionToken,
            },
          },
          `Connected as @${user.login}`,
          verifiedTargetOrigin,
        ),
      );
    } catch (err) {
      const msg = safeServerError(err, 'GitHub OAuth error');
      res.status(500).send(
        renderPopupHtml({ type: 'GITHUB_OAUTH_ERROR', error: msg }, msg, verifiedTargetOrigin),
      );
    }
  };

  app.get(
    ['/api/github/callback', '/api/github/callback/', '/auth/callback', '/auth/callback/'],
    githubRateLimit,
    oauthCallbackHandler,
  );

  // Connect a GitHub account via Personal Access Token (enables instant multi-account switching)
  app.post('/api/github/pat', githubRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const token = typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!token || token.length < 10) {
      res.status(400).json({ error: 'Please provide a valid GitHub Personal Access Token.' });
      return;
    }

    try {
      const userRes = await githubFetch('https://api.github.com/user', token);
      if (!userRes.ok) {
        res.status(401).json({ error: 'Invalid GitHub token or insufficient permissions.' });
        return;
      }

      const user = (await userRes.json()) as {
        id: number;
        login: string;
        name: string | null;
        avatar_url: string;
        html_url: string;
      };

      const sessionToken = encryptToken(token);
      res.json({
        account: {
          id: user.id,
          login: user.login,
          name: user.name,
          avatarUrl: user.avatar_url,
          htmlUrl: user.html_url,
          authType: 'pat',
          sessionToken,
        },
      });
    } catch (err) {
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Failed to verify GitHub token.',
      });
    }
  });

  app.get('/api/github/repos', githubRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const token = extractGitHubToken(req);
    if (!token) {
      res.status(401).json({ error: 'GitHub account not connected.' });
      return;
    }

    try {
      const ghRes = await githubFetch(
        'https://api.github.com/user/repos?sort=updated&per_page=100&affiliation=owner,collaborator,organization_member',
        token,
      );
      if (!ghRes.ok) {
        const errData = (await ghRes.json().catch(() => ({}))) as { message?: string };
        res.status(ghRes.status).json({ error: errData.message || 'Failed to fetch repositories.' });
        return;
      }

      const repos = (await ghRes.json()) as Array<{
        id: number;
        name: string;
        full_name: string;
        owner: { login: string };
        private: boolean;
        default_branch: string;
        description: string | null;
        updated_at: string;
        language: string | null;
        html_url: string;
      }>;

      res.json({
        repos: repos.map((r) => ({
          id: r.id,
          name: r.name,
          fullName: r.full_name,
          owner: r.owner.login,
          private: r.private,
          defaultBranch: r.default_branch || 'main',
          description: r.description,
          updatedAt: r.updated_at,
          language: r.language,
          htmlUrl: r.html_url,
        })),
      });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'GitHub error.') });
    }
  });

  app.post('/api/github/repos', githubRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const token = extractGitHubToken(req);
    if (!token) {
      res.status(401).json({ error: 'Connect a GitHub account first to create a repository.' });
      return;
    }

    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const description = typeof req.body?.description === 'string' ? req.body.description.trim() : '';
    const isPrivate = Boolean(req.body?.private);

    if (!GITHUB_REPO_RE.test(rawName)) {
      res.status(400).json({
        error: 'Repository name can only contain letters, numbers, dots, hyphens, and underscores.',
      });
      return;
    }

    try {
      const ghRes = await githubFetch('https://api.github.com/user/repos', token, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: rawName,
          description,
          private: isPrivate,
          auto_init: true,
        }),
      });

      const data = (await ghRes.json()) as {
        id?: number;
        name?: string;
        full_name?: string;
        owner?: { login: string };
        private?: boolean;
        default_branch?: string;
        description?: string | null;
        updated_at?: string;
        language?: string | null;
        html_url?: string;
        message?: string;
        errors?: Array<{ message?: string }>;
      };

      if (!ghRes.ok) {
        const details = data.errors?.[0]?.message || data.message || 'Failed to create repository.';
        res.status(ghRes.status).json({ error: details });
        return;
      }

      res.json({
        repo: {
          id: data.id,
          name: data.name,
          fullName: data.full_name,
          owner: data.owner?.login || '',
          private: Boolean(data.private),
          defaultBranch: data.default_branch || 'main',
          description: data.description || null,
          updatedAt: data.updated_at || new Date().toISOString(),
          language: data.language || null,
          htmlUrl: data.html_url || '',
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'GitHub create repo failed.' });
    }
  });

  app.get('/api/github/repos/:owner/:repo/branches', githubRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const owner = String(req.params.owner || '');
    const repo = String(req.params.repo || '');
    if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
      res.status(400).json({ error: 'Invalid repository owner or name.' });
      return;
    }

    const token = extractGitHubToken(req);
    try {
      const ghRes = await githubFetch(
        `https://api.github.com/repos/${owner}/${repo}/branches?per_page=100`,
        token,
      );
      if (!ghRes.ok) {
        res.status(ghRes.status).json({ error: 'Failed to load branches.' });
        return;
      }
      const branches = (await ghRes.json()) as Array<{ name: string }>;
      res.json({ branches: branches.map((b) => b.name) });
    } catch (err) {
      res.status(500).json({ error: safeServerError(err, 'Failed to load branches.') });
    }
  });

  app.post('/api/github/import', githubRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const token = extractGitHubToken(req);
    const repoInput = typeof req.body?.repoInput === 'string' ? req.body.repoInput : '';
    let owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
    let repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
    let branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : '';

    if (repoInput && (!owner || !repo)) {
      const parsed = parseOwnerRepo(repoInput);
      if (!parsed) {
        res.status(400).json({ error: 'Enter a valid GitHub repo (e.g. owner/repo or https://github.com/owner/repo).' });
        return;
      }
      owner = parsed.owner;
      repo = parsed.repo;
    }

    if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
      res.status(400).json({ error: 'Invalid repository owner or name.' });
      return;
    }

    try {
      const metaRes = await githubFetch(`https://api.github.com/repos/${owner}/${repo}`, token);
      if (!metaRes.ok) {
        const err = (await metaRes.json().catch(() => ({}))) as { message?: string };
        res.status(metaRes.status).json({ error: err.message || 'Repository not found or access denied.' });
        return;
      }

      const meta = (await metaRes.json()) as {
        default_branch: string;
        private: boolean;
        html_url: string;
      };
      const targetBranch = branch && GITHUB_BRANCH_RE.test(branch) ? branch : (meta.default_branch || 'main');

      const treeRes = await githubFetch(
        `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(targetBranch)}?recursive=1`,
        token,
      );

      if (treeRes.status === 409 || treeRes.status === 404) {
        // Empty repository
        res.json({
          owner,
          repo,
          branch: targetBranch,
          private: meta.private,
          htmlUrl: meta.html_url,
          files: {
            'README.md': `# ${repo}\n\nInitialized in Nexto Code.\n`,
          },
          truncated: false,
        });
        return;
      }

      if (!treeRes.ok) {
        res.status(treeRes.status).json({ error: 'Failed to read repository file tree.' });
        return;
      }

      const treeData = (await treeRes.json()) as {
        tree: Array<{ path: string; type: string; size?: number; sha: string }>;
      };

      const candidateBlobs = (treeData.tree || [])
        .filter(
          (entry) =>
            entry.type === 'blob' &&
            !isSkippableRepoFile(entry.path) &&
            (entry.size ?? 0) <= 350_000,
        )
        .slice(0, 120);

      const files: Record<string, string> = {};
      const CONCURRENCY = 8;

      for (let i = 0; i < candidateBlobs.length; i += CONCURRENCY) {
        const batch = candidateBlobs.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (item) => {
            const safePath = sanitizeWorkspacePath(item.path);
            if (!safePath) return;
            const blobRes = await githubFetch(
              `https://api.github.com/repos/${owner}/${repo}/git/blobs/${item.sha}`,
              token,
            );
            if (!blobRes.ok) return;
            const blobJson = (await blobRes.json()) as { content?: string; encoding?: string };
            if (blobJson.content && blobJson.encoding === 'base64') {
              const decoded = Buffer.from(blobJson.content.replace(/\n/g, ''), 'base64').toString('utf8');
              if (!decoded.includes('\u0000')) {
                files[safePath] = decoded;
              }
            }
          }),
        );
      }

      res.json({
        owner,
        repo,
        branch: targetBranch,
        private: meta.private,
        htmlUrl: meta.html_url,
        files,
        truncated: (treeData.tree || []).length > candidateBlobs.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Import failed.' });
    }
  });

  app.post('/api/github/push', githubRateLimit, requireClientAttestation, async (req: Request, res: Response) => {
    const token = extractGitHubToken(req);
    if (!token) {
      res.status(401).json({ error: 'Connect a GitHub account before pushing.' });
      return;
    }

    const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
    const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
    const branch = typeof req.body?.branch === 'string' && GITHUB_BRANCH_RE.test(req.body.branch.trim())
      ? req.body.branch.trim()
      : 'main';
    const message = typeof req.body?.message === 'string' && req.body.message.trim()
      ? req.body.message.trim()
      : 'Update project via Nexto Code';
    const rawFiles = req.body?.files as Record<string, unknown> | undefined;

    if (!GITHUB_OWNER_RE.test(owner) || !GITHUB_REPO_RE.test(repo)) {
      res.status(400).json({ error: 'Invalid repository owner or name.' });
      return;
    }
    if (!rawFiles || typeof rawFiles !== 'object' || Object.keys(rawFiles).length === 0) {
      res.status(400).json({ error: 'Workspace has no files to push.' });
      return;
    }

    const sanitizedEntries: Array<[string, string]> = [];
    for (const [rawPath, content] of Object.entries(rawFiles)) {
      const safePath = sanitizeWorkspacePath(rawPath);
      if (safePath && typeof content === 'string') {
        sanitizedEntries.push([safePath, content]);
      }
    }

    if (sanitizedEntries.length === 0) {
      res.status(400).json({ error: 'No valid text files to push.' });
      return;
    }

    try {
      // 1. Check branch ref or repo default branch
      let baseCommitSha: string | null = null;
      let refExists = false;

      const refRes = await githubFetch(
        `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(branch)}`,
        token,
      );

      if (refRes.ok) {
        const refData = (await refRes.json()) as { object?: { sha: string } };
        baseCommitSha = refData.object?.sha || null;
        refExists = Boolean(baseCommitSha);
      } else {
        // Check if repo is completely empty or branch just doesn't exist yet
        const repoRes = await githubFetch(`https://api.github.com/repos/${owner}/${repo}`, token);
        if (!repoRes.ok) {
          res.status(repoRes.status).json({ error: 'Repository not found or access denied.' });
          return;
        }
        const repoInfo = (await repoRes.json()) as { default_branch?: string };
        const defaultBranch = repoInfo.default_branch || 'main';
        const defaultRefRes = await githubFetch(
          `https://api.github.com/repos/${owner}/${repo}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
          token,
        );

        if (defaultRefRes.ok) {
          const defData = (await defaultRefRes.json()) as { object?: { sha: string } };
          baseCommitSha = defData.object?.sha || null;
        } else {
          // Empty repo: bootstrap initial commit via Contents API so Git Data API works
          const [firstPath, firstContent] = sanitizedEntries[0];
          const initRes = await githubFetch(
            `https://api.github.com/repos/${owner}/${repo}/contents/${firstPath.split('/').map(encodeURIComponent).join('/')}`,
            token,
            {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                message: 'chore: initialize repository via Nexto Code',
                content: Buffer.from(firstContent, 'utf8').toString('base64'),
                branch,
              }),
            },
          );
          if (!initRes.ok) {
            const errJson = (await initRes.json().catch(() => ({}))) as { message?: string };
            res.status(initRes.status).json({
              error: errJson.message || 'Failed to initialize empty repository.',
            });
            return;
          }
          const initJson = (await initRes.json()) as { commit?: { sha: string } };
          baseCommitSha = initJson.commit?.sha || null;
          refExists = true;
        }
      }

      if (!baseCommitSha) {
        res.status(500).json({ error: 'Could not resolve base commit SHA on GitHub.' });
        return;
      }

      // 2. Create blobs concurrently
      const treeItems: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
      const CONCURRENCY = 6;

      for (let i = 0; i < sanitizedEntries.length; i += CONCURRENCY) {
        const batch = sanitizedEntries.slice(i, i + CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async ([filePath, content]) => {
            const blobRes = await githubFetch(
              `https://api.github.com/repos/${owner}/${repo}/git/blobs`,
              token,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  content,
                  encoding: 'utf-8',
                }),
              },
            );
            if (!blobRes.ok) {
              const errData = (await blobRes.json().catch(() => ({}))) as { message?: string };
              throw new Error(errData.message || `Failed creating blob for ${filePath}`);
            }
            const blobJson = (await blobRes.json()) as { sha: string };
            return {
              path: filePath,
              mode: '100644' as const,
              type: 'blob' as const,
              sha: blobJson.sha,
            };
          }),
        );
        treeItems.push(...batchResults);
      }

      // 3. Create tree (full snapshot tree)
      const treeRes = await githubFetch(
        `https://api.github.com/repos/${owner}/${repo}/git/trees`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ tree: treeItems }),
        },
      );
      if (!treeRes.ok) {
        const errData = (await treeRes.json().catch(() => ({}))) as { message?: string };
        res.status(treeRes.status).json({ error: errData.message || 'Failed to create git tree.' });
        return;
      }
      const treeJson = (await treeRes.json()) as { sha: string };

      // 4. Create commit
      const commitRes = await githubFetch(
        `https://api.github.com/repos/${owner}/${repo}/git/commits`,
        token,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            message,
            tree: treeJson.sha,
            parents: [baseCommitSha],
          }),
        },
      );
      if (!commitRes.ok) {
        const errData = (await commitRes.json().catch(() => ({}))) as { message?: string };
        res.status(commitRes.status).json({ error: errData.message || 'Failed to create commit.' });
        return;
      }
      const commitJson = (await commitRes.json()) as { sha: string; html_url?: string };

      // 5. Update or create branch ref
      const updateRefRes = refExists
        ? await githubFetch(
            `https://api.github.com/repos/${owner}/${repo}/git/refs/heads/${encodeURIComponent(branch)}`,
            token,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ sha: commitJson.sha, force: false }),
            },
          )
        : await githubFetch(
            `https://api.github.com/repos/${owner}/${repo}/git/refs`,
            token,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ ref: `refs/heads/${branch}`, sha: commitJson.sha }),
            },
          );

      if (!updateRefRes.ok) {
        const errData = (await updateRefRes.json().catch(() => ({}))) as { message?: string };
        res.status(updateRefRes.status).json({ error: errData.message || 'Failed to update branch ref.' });
        return;
      }

      res.json({
        commitSha: commitJson.sha,
        commitUrl: commitJson.html_url || `https://github.com/${owner}/${repo}/commit/${commitJson.sha}`,
        branch,
        filesPushed: treeItems.length,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Push failed.' });
    }
  });
}
