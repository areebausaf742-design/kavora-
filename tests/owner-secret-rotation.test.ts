// @vitest-environment node
/**
 * Owner-secret rotation.
 *
 * Root cause this pins: guest identity is a one-year HMAC cookie signed with a
 * single KAVORA_OWNER_SECRET. Before this change, rotating that secret
 * invalidated every outstanding cookie at once - every guest silently became a
 * new owner and lost access to their threads, artifacts and memory - so in
 * practice the secret could never be rotated after a leak.
 *
 * KAVORA_OWNER_SECRET_PREVIOUS is accepted for verification only. A cookie
 * signed with a previous secret keeps its owner id and is re-signed with the
 * current one. Forged, expired and unknown-secret cookies must still be
 * rejected.
 */
import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOwner } from '@/server/identity/owner';

const OLD_SECRET = 'rotation-old-owner-secret-0123456789';
const NEW_SECRET = 'rotation-new-owner-secret-abcdefghij';
const THIRD_SECRET = 'rotation-third-owner-secret-klmnopqrs';

function requestWithCookie(cookie?: string): Request {
  const headers = new Headers();
  if (cookie) headers.set('cookie', cookie);
  return new Request('http://localhost/api/rag/query', { method: 'POST', headers });
}

function cookieValueFrom(setCookie: string): string {
  return setCookie.split(';')[0];
}

function ownerIdFrom(setCookie: string): string {
  return cookieValueFrom(setCookie).replace('kavora_owner=', '').split('.')[0];
}

async function issueCookieWith(secret: string): Promise<string> {
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('KAVORA_OWNER_SECRET', secret);
  vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', '');
  const issued = await getOwner(requestWithCookie());
  return cookieValueFrom(issued.setCookie!);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('owner secret rotation', () => {
  it('keeps the owner id and re-signs when the cookie was signed with the previous secret', async () => {
    const cookie = await issueCookieWith(OLD_SECRET);
    const originalOwnerId = cookie.replace('kavora_owner=', '').split('.')[0];

    vi.stubEnv('KAVORA_OWNER_SECRET', NEW_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', OLD_SECRET);

    const rotated = await getOwner(requestWithCookie(cookie));
    expect(rotated.ownerId).toBe(originalOwnerId);
    // Re-issued so the cookie heals on this request.
    expect(rotated.setCookie).not.toBeNull();
    expect(ownerIdFrom(rotated.setCookie!)).toBe(originalOwnerId);
  });

  it('re-signs with the current secret only, so the healed cookie needs no fallback', async () => {
    const cookie = await issueCookieWith(OLD_SECRET);

    vi.stubEnv('KAVORA_OWNER_SECRET', NEW_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', OLD_SECRET);
    const rotated = await getOwner(requestWithCookie(cookie));
    const healed = cookieValueFrom(rotated.setCookie!);

    // Drop the fallback entirely: the healed cookie must still verify.
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', '');
    const afterCleanup = await getOwner(requestWithCookie(healed));
    expect(afterCleanup.ownerId).toBe(rotated.ownerId);
    expect(afterCleanup.setCookie).toBeNull();
  });

  it('accepts a comma-separated list so two overlapping rotations still verify', async () => {
    const cookie = await issueCookieWith(OLD_SECRET);

    vi.stubEnv('KAVORA_OWNER_SECRET', THIRD_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', ` ${NEW_SECRET} , ${OLD_SECRET} `);

    const rotated = await getOwner(requestWithCookie(cookie));
    expect(rotated.ownerId).toBe(cookie.replace('kavora_owner=', '').split('.')[0]);
  });

  it('still rejects a cookie signed with a secret that is not current or previous', async () => {
    const cookie = await issueCookieWith('unrelated-secret-zzzzzzzzzzzzzzzz');
    const originalOwnerId = cookie.replace('kavora_owner=', '').split('.')[0];

    vi.stubEnv('KAVORA_OWNER_SECRET', NEW_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', OLD_SECRET);

    const result = await getOwner(requestWithCookie(cookie));
    expect(result.ownerId).not.toBe(originalOwnerId);
    expect(result.setCookie).not.toBeNull();
  });

  it('still rejects a tampered cookie even when a previous secret is configured', async () => {
    const cookie = await issueCookieWith(OLD_SECRET);
    const tampered = `${cookie.slice(0, -1)}${cookie.endsWith('a') ? 'b' : 'a'}`;

    vi.stubEnv('KAVORA_OWNER_SECRET', NEW_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', OLD_SECRET);

    const result = await getOwner(requestWithCookie(tampered));
    expect(result.ownerId).not.toBe(cookie.replace('kavora_owner=', '').split('.')[0]);
    expect(result.setCookie).not.toBeNull();
  });

  it('still rejects an expired cookie that was correctly signed with the previous secret', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', NEW_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', OLD_SECRET);

    const ownerId = 'expired-rotated-owner-id';
    const expiresAt = Date.now() - 10_000;
    const sig = createHmac('sha256', OLD_SECRET).update(`${ownerId}.${expiresAt}`).digest('hex');
    const result = await getOwner(requestWithCookie(`kavora_owner=${ownerId}.${expiresAt}.${sig}`));

    expect(result.ownerId).not.toBe(ownerId);
    expect(result.setCookie).not.toBeNull();
  });

  it('ignores an empty or self-referential previous-secret value', async () => {
    const cookie = await issueCookieWith(NEW_SECRET);
    const ownerId = cookie.replace('kavora_owner=', '').split('.')[0];

    // Duplicates of the current secret and blank entries must not change behaviour.
    vi.stubEnv('KAVORA_OWNER_SECRET', NEW_SECRET);
    vi.stubEnv('KAVORA_OWNER_SECRET_PREVIOUS', ` , ${NEW_SECRET} , `);

    const result = await getOwner(requestWithCookie(cookie));
    expect(result.ownerId).toBe(ownerId);
    expect(result.setCookie).toBeNull();
  });
});
