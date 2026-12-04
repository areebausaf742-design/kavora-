import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'kavora_owner';
const ONE_YEAR_MS = 365 * 24 * 60 * 60 * 1000;
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;
const DEV_OWNER_ID = 'dev-owner-00000000-0000-0000-0000-000000000000';
const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

function getSecret(): string {
  const secret = process.env.KAVORA_OWNER_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === 'production') {
    throw new Error('KAVORA_OWNER_SECRET is not configured');
  }
  return DEV_SECRET;
}

function isDevMode(): boolean {
  return !process.env.KAVORA_OWNER_SECRET?.trim() && process.env.NODE_ENV !== 'production';
}

function sign(ownerId: string, expiresAt: number, secret: string): string {
  return createHmac('sha256', secret).update(`${ownerId}.${expiresAt}`).digest('hex');
}

function buildSetCookie(ownerId: string, secret: string): string {
  const expiresAt = Date.now() + ONE_YEAR_MS;
  const sig = sign(ownerId, expiresAt, secret);
  const value = `${ownerId}.${expiresAt}.${sig}`;
  const expires = new Date(expiresAt).toUTCString();
  return `${COOKIE_NAME}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${ONE_YEAR_SECONDS}; Expires=${expires}`;
}

function parseCookieHeader(header: string | null): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${COOKIE_NAME}=`)) {
      return trimmed.slice(COOKIE_NAME.length + 1);
    }
  }
  return null;
}

function verify(value: string, secret: string): string | null {
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [ownerId, expiresAtStr, sig] = parts;
  if (!ownerId || !expiresAtStr || !sig) return null;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return null;
  const expected = sign(ownerId, expiresAt, secret);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  try {
    if (!timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  return ownerId;
}

export async function getOwner(request: Request): Promise<{ ownerId: string; setCookie: string | null }> {
  const secret = getSecret();
  const cookieHeader = request.headers.get('cookie');
  const raw = parseCookieHeader(cookieHeader);
  if (raw) {
    const ownerId = verify(raw, secret);
    if (ownerId) {
      return { ownerId, setCookie: null };
    }
  }
  const ownerId = isDevMode() ? DEV_OWNER_ID : randomUUID();
  const setCookie = buildSetCookie(ownerId, secret);
  return { ownerId, setCookie };
}

export function withOwnerCookie(response: Response, owner: { setCookie: string | null }): Response {
  const headers = new Headers(response.headers);
  // Every owner-associated response is private, including validation errors and
  // responses where no new cookie was minted.
  headers.set('Cache-Control', 'no-store');
  if (owner.setCookie) headers.append('Set-Cookie', owner.setCookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
