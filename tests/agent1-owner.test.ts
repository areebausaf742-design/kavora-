import { createHmac } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getOwner, withOwnerCookie } from '@/server/identity/owner';

const PROD_SECRET = 'test-owner-secret-0123456789abcdef';

function requestWithCookie(cookie?: string): Request {
  const headers = new Headers();
  if (cookie) headers.set('cookie', cookie);
  return new Request('http://localhost/api/rag/query', { method: 'POST', headers });
}

function cookieValueFrom(setCookie: string): string {
  return setCookie.split(';')[0];
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('owner identity (Step A)', () => {
  it('fails closed in production when KAVORA_OWNER_SECRET is missing', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');
    await expect(getOwner(requestWithCookie())).rejects.toThrow('KAVORA_OWNER_SECRET');
  });

  it('issues an httpOnly, Secure, SameSite=Lax cookie with a one-year expiry', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const first = await getOwner(requestWithCookie());
    expect(first.setCookie).not.toBeNull();
    expect(first.setCookie).toContain('HttpOnly');
    expect(first.setCookie).toContain('Secure');
    expect(first.setCookie).toContain('SameSite=Lax');
    expect(first.setCookie).toContain('Max-Age=31536000');
    expect(first.setCookie).toContain('Path=/');
    expect(first.ownerId).toBeTruthy();
  });

  it('round-trips a valid cookie and does not re-issue one', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const first = await getOwner(requestWithCookie());
    const cookie = cookieValueFrom(first.setCookie!);
    const second = await getOwner(requestWithCookie(cookie));
    expect(second.ownerId).toBe(first.ownerId);
    expect(second.setCookie).toBeNull();
  });

  it('rejects a tampered cookie and issues a fresh owner', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const first = await getOwner(requestWithCookie());
    const cookie = cookieValueFrom(first.setCookie!);
    const tampered = `${cookie.slice(0, -1)}${cookie.endsWith('a') ? 'b' : 'a'}`;
    const second = await getOwner(requestWithCookie(tampered));
    expect(second.ownerId).not.toBe(first.ownerId);
    expect(second.setCookie).not.toBeNull();
  });

  it('rejects a cookie signed with a different secret', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const first = await getOwner(requestWithCookie());
    const cookie = cookieValueFrom(first.setCookie!);
    vi.stubEnv('KAVORA_OWNER_SECRET', 'different-secret-abcdef0123456789');
    const second = await getOwner(requestWithCookie(cookie));
    expect(second.ownerId).not.toBe(first.ownerId);
    expect(second.setCookie).not.toBeNull();
  });

  it('rejects a correctly signed but expired cookie', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const ownerId = 'expired-owner-id';
    const expiresAt = Date.now() - 10_000;
    const sig = createHmac('sha256', PROD_SECRET).update(`${ownerId}.${expiresAt}`).digest('hex');
    const cookie = `kavora_owner=${ownerId}.${expiresAt}.${sig}`;
    const second = await getOwner(requestWithCookie(cookie));
    expect(second.ownerId).not.toBe(ownerId);
    expect(second.setCookie).not.toBeNull();
  });

  it('never trusts an owner id from headers or query strings', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const headers = new Headers({ 'x-owner-id': 'attacker-owner', 'x-forwarded-user': 'attacker-owner' });
    const request = new Request('http://localhost/api/rag/query?ownerId=attacker-owner', { method: 'POST', headers });
    const owner = await getOwner(request);
    expect(owner.ownerId).not.toBe('attacker-owner');
  });

  it('attaches the Set-Cookie header to responses via withOwnerCookie', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', PROD_SECRET);
    const owner = await getOwner(requestWithCookie());
    const response = withOwnerCookie(Response.json({ ok: true }), owner);
    expect(response.headers.get('set-cookie')).toBe(owner.setCookie);
    const untouched = withOwnerCookie(Response.json({ ok: true }), { setCookie: null });
    expect(untouched.headers.get('set-cookie')).toBeNull();
  });
});
