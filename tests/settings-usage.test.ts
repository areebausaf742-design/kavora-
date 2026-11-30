import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/usage/route';
import { nextUtcMidnight } from '@/app/api/usage/route';
import { incrementUsage, readUsage, resetSettingsStoreForTests } from '@/server/settings/store';

const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

function guestCookie(ownerId: string): string {
  const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000;
  const sig = createHmac('sha256', DEV_SECRET).update(`${ownerId}.${expiresAt}`).digest('hex');
  return `kv_guest=${ownerId}.${expiresAt}.${sig}`;
}

function getUsage(ownerId: string): Request {
  return new Request('http://localhost/api/usage', {
    headers: { cookie: guestCookie(ownerId) },
  });
}

beforeEach(() => {
  resetSettingsStoreForTests();
});

describe('usage counting/reset', () => {
  it('counts increments for the current UTC day', async () => {
    const owner = 'usage-owner-1';
    const today = new Date().toISOString().slice(0, 10);
    expect(await readUsage(owner, today)).toBe(0);
    await incrementUsage(owner, today);
    await incrementUsage(owner, today);
    expect(await readUsage(owner, today)).toBe(2);

    const response = await GET(getUsage(owner));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { count: number; limit: number; resetsAt: string };
    expect(body.count).toBe(2);
    expect(body.limit).toBe(40);
  });

  it('resetsAt is the next UTC midnight', () => {
    const resetsAt = new Date(nextUtcMidnight(new Date('2026-11-30T10:00:00.000Z')));
    expect(resetsAt.toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });

  it('isolates usage per owner', async () => {
    const today = new Date().toISOString().slice(0, 10);
    await incrementUsage('usage-owner-a', today);
    expect(await readUsage('usage-owner-a', today)).toBe(1);
    expect(await readUsage('usage-owner-b', today)).toBe(0);
  });
});
