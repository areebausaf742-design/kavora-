/**
 * Ensure every browser gets a signed guest cookie (`kv_guest`) so the
 * settings backend can key guest data by owner id. Signed-in users resolve
 * from their Supabase session in route handlers; this middleware only mints
 * the guest cookie when one is missing or invalid.
 *
 * Uses Web Crypto (Edge-compatible) with the same HMAC format as the Node
 * verifier in `src/server/settings/owner.ts`: `${id}.${expiresAt}.${hex}`.
 */

import { NextResponse, type NextRequest } from 'next/server';

const GUEST_COOKIE_NAME = 'kv_guest';
const ONE_YEAR_SECONDS = 365 * 24 * 60 * 60;
const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

function getSecret(): string {
  const secret = process.env.KAVORA_OWNER_SECRET?.trim();
  if (secret) return secret;
  return DEV_SECRET;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return [...new Uint8Array(signature)]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function verify(value: string): Promise<boolean> {
  const parts = value.split('.');
  if (parts.length !== 3) return false;
  const [ownerId, expiresAtStr, sig] = parts;
  if (!ownerId || !expiresAtStr || !sig) return false;
  const expiresAt = Number(expiresAtStr);
  if (!Number.isFinite(expiresAt) || expiresAt < Date.now()) return false;
  const expected = await hmacHex(getSecret(), `${ownerId}.${expiresAt}`);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i += 1) {
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  return diff === 0;
}

export async function middleware(request: NextRequest): Promise<NextResponse> {
  const response = NextResponse.next();
  try {
    const raw = request.cookies.get(GUEST_COOKIE_NAME)?.value ?? null;
    if (raw && (await verify(raw))) {
      return response;
    }
    const guestId = crypto.randomUUID();
    const expiresAt = Date.now() + ONE_YEAR_SECONDS * 1000;
    const sig = await hmacHex(getSecret(), `${guestId}.${expiresAt}`);
    const value = `${guestId}.${expiresAt}.${sig}`;
    response.cookies.set(GUEST_COOKIE_NAME, value, {
      path: '/',
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      maxAge: ONE_YEAR_SECONDS,
    });
  } catch {
    // Never block a request on cookie minting.
  }
  return response;
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)',
  ],
};
