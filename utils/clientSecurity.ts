import type { Message } from '../types';

const SAFE_IMAGE_DATA_URL_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/;

let inMemoryClientSeal = '';

export function setClientSeal(seal?: string | null) {
  if (typeof seal === 'string' && seal.trim().length > 16) {
    inMemoryClientSeal = seal.trim();
  }
}

export function getClientSeal(): string {
  return inMemoryClientSeal;
}

export function withClientSealHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra || {}) };
  if (inMemoryClientSeal) {
    headers['X-Nexto-Seal'] = inMemoryClientSeal;
  }
  return headers;
}

function getConfiguredAllowedHosts(): string[] {
  const raw = [
    (import.meta as any)?.env?.VITE_ALLOWED_HOSTS,
    (import.meta as any)?.env?.VITE_APP_URL,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .join(',');

  if (!raw) return [];
  return raw
    .split(',')
    .map((item) => {
      const trimmed = item.trim().toLowerCase();
      if (!trimmed) return '';
      try {
        return trimmed.includes('://') ? new URL(trimmed).hostname.toLowerCase() : trimmed.split(':')[0];
      } catch {
        return trimmed.split(':')[0];
      }
    })
    .filter(Boolean);
}

export function isAuthorizedRuntimeHost(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname.toLowerCase();
  if (!host) return false;
  if (host === 'nexto-done.vercel.app') return true;
  if (host.startsWith('nexto-done-') && host.endsWith('.vercel.app')) return true;
  if (getConfiguredAllowedHosts().includes(host)) return true;
  if (host === 'localhost' || host === '127.0.0.1') return true;
  if (host.endsWith('.run.app')) return true;
  return false;
}

export function isAllowedOriginStrictly(origin: string, extraOrigin?: string | null): boolean {
  try {
    const u = new URL(origin);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    if (typeof window !== 'undefined' && u.origin === window.location.origin) return true;
    if (extraOrigin) {
      try {
        if (u.origin === new URL(extraOrigin).origin) return true;
      } catch {
        // ignore invalid extraOrigin
      }
    }
    const host = u.hostname.toLowerCase();
    if (host === 'next-nexto.vercel.app' || host === 'nexto-done.vercel.app') return true;
    if (host.startsWith('nexto-done-') && host.endsWith('.vercel.app')) return true;
    if (getConfiguredAllowedHosts().includes(host)) return true;
    if (host === 'localhost' || host === '127.0.0.1') return true;
    if (
      typeof window !== 'undefined' &&
      window.location.hostname.toLowerCase().endsWith('.run.app') &&
      host.endsWith('.run.app')
    ) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export function isSafeImageDataUrl(src?: string | null): src is string {
  if (!src || typeof src !== 'string') return false;
  const trimmed = src.trim();
  return trimmed.length <= 5_000_000 && SAFE_IMAGE_DATA_URL_RE.test(trimmed);
}

export function sanitizeStoredMessages(raw: unknown): Message[] {
  if (!Array.isArray(raw)) return [];
  const safe: Message[] = [];
  for (const item of raw.slice(-100)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const role = obj.role === 'user' || obj.role === 'model' ? obj.role : null;
    const content = typeof obj.content === 'string' ? obj.content.slice(0, 50_000) : null;
    if (!role || content === null) continue;
    const image =
      typeof obj.image === 'string' && isSafeImageDataUrl(obj.image) ? obj.image : undefined;
    safe.push(image ? { role, content, image } : { role, content });
  }
  return safe;
}
