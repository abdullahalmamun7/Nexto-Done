import crypto from 'crypto';

// Runtime ephemeral fallback key generated once per process when env secrets are unset.
// Never uses a static hardcoded secret in source code.
const EPHEMERAL_RUNTIME_KEY = crypto.randomBytes(32);

function readPrimaryServerSecret(): string | null {
  const priorityEnvKeys = [
    'SESSION_SECRET',
    'NEXT_SSO_SECRET',
    'SSO_SECRET',
    'GITHUB_CLIENT_SECRET',
    'GITHUB_SECRET',
    'CLIENT_SECRET',
    'GEMINI_API_KEY',
    'API_KEY',
  ];

  for (const keyName of priorityEnvKeys) {
    const val = process.env[keyName];
    if (typeof val === 'string' && val.trim().length >= 8) {
      return val.trim();
    }
  }

  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    const norm = k.toLowerCase().replace(/[-_]/g, '');
    if (
      (norm === 'sessionsecret' ||
        norm === 'nextssosecret' ||
        norm === 'githubclientsecret' ||
        norm === 'clientsecret' ||
        norm === 'clientsecrets' ||
        norm === 'githubsecret' ||
        norm === 'geminiapikey' ||
        norm === 'apikey') &&
      v.trim().length >= 8
    ) {
      return v.trim();
    }
  }

  return null;
}

export function getPurposeKey(purpose: string): Buffer {
  const secret = readPrimaryServerSecret();
  if (secret) {
    return crypto
      .createHmac('sha256', secret)
      .update(`nexto-key-v3:${purpose}`)
      .digest();
  }
  return crypto
    .createHmac('sha256', EPHEMERAL_RUNTIME_KEY)
    .update(`nexto-ephemeral-v3:${purpose}`)
    .digest();
}

export function encryptToken(plainToken: string): string {
  const key = getPurposeKey('github-oauth-token');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainToken, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64url');
}

export function decryptToken(sealedToken: string): string | null {
  try {
    const raw = Buffer.from(sealedToken, 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const key = getPurposeKey('github-oauth-token');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function createOAuthState(payload: { redirectUri: string; openerOrigin?: string }): string {
  const data = Buffer.from(
    JSON.stringify({
      redirectUri: payload.redirectUri,
      ...(payload.openerOrigin ? { openerOrigin: payload.openerOrigin } : {}),
      nonce: crypto.randomBytes(16).toString('hex'),
      ts: Date.now(),
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPurposeKey('github-oauth-state'))
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifyOAuthState(
  state: string,
): { redirectUri: string; openerOrigin?: string } | null {
  try {
    const parts = state.split('.');
    if (parts.length !== 2) return null;
    const [data, sig] = parts;
    const key = getPurposeKey('github-oauth-state');
    const expectedSig = crypto.createHmac('sha256', key).update(data).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    let valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!valid) {
      const expectedSigStd = crypto.createHmac('sha256', key).update(data).digest('base64');
      const bStd = Buffer.from(expectedSigStd);
      valid = a.length === bStd.length && crypto.timingSafeEqual(a, bStd);
    }
    if (!valid) return null;

    const decoded = Buffer.from(data, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as {
      redirectUri?: string;
      openerOrigin?: string;
      ts?: number;
    };
    if (!parsed.redirectUri) return null;
    if (!parsed.ts || Date.now() - parsed.ts > 30 * 60 * 1000) return null;
    return {
      redirectUri: parsed.redirectUri,
      ...(typeof parsed.openerOrigin === 'string' ? { openerOrigin: parsed.openerOrigin } : {}),
    };
  } catch {
    return null;
  }
}

export function encryptPurposeToken(purpose: string, plainText: string): string {
  const key = getPurposeKey(purpose);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64url');
}

export function decryptPurposeToken(purpose: string, sealedToken: string): string | null {
  try {
    const raw = Buffer.from(sealedToken, 'base64url');
    if (raw.length < 29) return null;
    const iv = raw.subarray(0, 12);
    const authTag = raw.subarray(12, 28);
    const ciphertext = raw.subarray(28);
    const key = getPurposeKey(purpose);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function createPurposeOAuthState(
  purpose: string,
  payload: { redirectUri: string; openerOrigin?: string },
): string {
  const data = Buffer.from(
    JSON.stringify({
      redirectUri: payload.redirectUri,
      ...(payload.openerOrigin ? { openerOrigin: payload.openerOrigin } : {}),
      nonce: crypto.randomBytes(16).toString('hex'),
      ts: Date.now(),
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getPurposeKey(purpose))
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

export function verifyPurposeOAuthState(
  purpose: string,
  state: string,
): { redirectUri: string; openerOrigin?: string } | null {
  try {
    const parts = state.split('.');
    if (parts.length !== 2) return null;
    const [data, sig] = parts;
    const key = getPurposeKey(purpose);
    const expectedSig = crypto.createHmac('sha256', key).update(data).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const decoded = Buffer.from(data, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as {
      redirectUri?: string;
      openerOrigin?: string;
      ts?: number;
    };
    if (!parsed.redirectUri) return null;
    if (!parsed.ts || Date.now() - parsed.ts > 30 * 60 * 1000) return null;
    return {
      redirectUri: parsed.redirectUri,
      ...(typeof parsed.openerOrigin === 'string' ? { openerOrigin: parsed.openerOrigin } : {}),
    };
  } catch {
    return null;
  }
}

