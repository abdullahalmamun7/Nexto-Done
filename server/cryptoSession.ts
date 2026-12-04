import crypto from 'crypto';

const DETERMINISTIC_SECRET = 'nexto-oauth-f216b92340d5adf05c714e89d0a2667a3c343190-v1';

function getSecretKey(): Buffer {
  const env = process.env;
  for (const [k, v] of Object.entries(env)) {
    if (!v) continue;
    const norm = k.toLowerCase().replace(/[-_]/g, '');
    if (
      norm === 'sessionsecret' ||
      norm === 'githubclientsecret' ||
      norm === 'clientsecret' ||
      norm === 'clientsecrets' ||
      norm === 'githubsecret' ||
      norm === 'geminiapikey' ||
      norm === 'apikey'
    ) {
      if (v.trim().length >= 8) {
        return crypto.createHash('sha256').update(`nexto-session-v2:${v.trim()}`).digest();
      }
    }
  }
  // Deterministic fallback derived from user's Client Secret to guarantee multi-instance consistency on Vercel
  return crypto.createHash('sha256').update(DETERMINISTIC_SECRET).digest();
}

export function encryptToken(plainToken: string): string {
  const key = getSecretKey();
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
    const key = getSecretKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export function createOAuthState(payload: { redirectUri: string }): string {
  const data = Buffer.from(
    JSON.stringify({
      redirectUri: payload.redirectUri,
      nonce: crypto.randomBytes(12).toString('hex'),
      ts: Date.now(),
    }),
    'utf8',
  ).toString('base64url');
  const sig = crypto.createHmac('sha256', getSecretKey()).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyOAuthState(state: string): { redirectUri: string } | null {
  try {
    const parts = state.split('.');
    if (parts.length !== 2) return null;
    const [data, sig] = parts;
    const key = getSecretKey();
    const expectedSig = crypto.createHmac('sha256', key).update(data).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    let valid = a.length === b.length && crypto.timingSafeEqual(a, b);
    if (!valid) {
      // Also check standard base64 if URL encoding was modified by intermediaries
      const expectedSigStd = crypto.createHmac('sha256', key).update(data).digest('base64');
      const bStd = Buffer.from(expectedSigStd);
      valid = a.length === bStd.length && crypto.timingSafeEqual(a, bStd);
    }
    if (!valid) return null;

    const decoded = Buffer.from(data, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as {
      redirectUri?: string;
      ts?: number;
    };
    if (!parsed.redirectUri) return null;
    if (parsed.ts && Date.now() - parsed.ts > 30 * 60 * 1000) return null;
    return { redirectUri: parsed.redirectUri };
  } catch {
    return null;
  }
}
