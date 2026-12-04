import crypto from 'crypto';

const EPHEMERAL_SECRET = crypto.randomBytes(32);

function getSecretKey(): Buffer {
  const envSecret = process.env.SESSION_SECRET;
  if (envSecret && envSecret.trim().length >= 16) {
    return crypto.createHash('sha256').update(envSecret.trim()).digest();
  }
  const derivedSource =
    process.env.GITHUB_CLIENT_SECRET ||
    process.env.CLIENT_SECRET ||
    process.env.GEMINI_API_KEY ||
    process.env.API_KEY;
  if (derivedSource && derivedSource.trim().length >= 8) {
    return crypto
      .createHash('sha256')
      .update(`nexto-code-session-key-v1:${derivedSource.trim()}`)
      .digest();
  }
  return EPHEMERAL_SECRET;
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
    const expectedSig = crypto.createHmac('sha256', getSecretKey()).update(data).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;

    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as {
      redirectUri?: string;
      ts?: number;
    };
    if (!parsed.redirectUri || !parsed.ts) return null;
    if (Date.now() - parsed.ts > 15 * 60 * 1000) return null;
    return { redirectUri: parsed.redirectUri };
  } catch {
    return null;
  }
}
