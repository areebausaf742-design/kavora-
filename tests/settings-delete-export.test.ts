import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { DELETE } from '@/app/api/conversations/route';
import { GET } from '@/app/api/export/route';
import { getDatabase, resetDatabase } from '@/server/db/repository';
import { resetSettingsStoreForTests } from '@/server/settings/store';

const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

function guestCookie(ownerId: string): string {
  const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000;
  const sig = createHmac('sha256', DEV_SECRET).update(`${ownerId}.${expiresAt}`).digest('hex');
  return `kv_guest=${ownerId}.${expiresAt}.${sig}`;
}

beforeEach(() => {
  resetSettingsStoreForTests();
  resetDatabase({ persistPath: null });
});

describe('delete-all confirm header', () => {
  it('requires x-confirm: delete-all', async () => {
    const owner = 'delete-owner-1';
    const database = getDatabase();
    database.createThread(owner, { title: 'To delete', group: null, modelId: null, messages: [], branchFrom: null });

    const missing = await DELETE(
      new Request('http://localhost/api/conversations', {
        method: 'DELETE',
        headers: { cookie: guestCookie(owner) },
      }),
    );
    expect(missing.status).toBe(400);

    const wrong = await DELETE(
      new Request('http://localhost/api/conversations', {
        method: 'DELETE',
        headers: { cookie: guestCookie(owner), 'x-confirm': 'yes' },
      }),
    );
    expect(wrong.status).toBe(400);

    const ok = await DELETE(
      new Request('http://localhost/api/conversations', {
        method: 'DELETE',
        headers: { cookie: guestCookie(owner), 'x-confirm': 'delete-all' },
      }),
    );
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { deleted: number };
    expect(body.deleted).toBe(1);
  });
});

describe('export owner isolation', () => {
  it('only exports the requesting owner data with attachment header', async () => {
    const ownerA = 'export-owner-a';
    const ownerB = 'export-owner-b';
    const database = getDatabase();
    database.createThread(ownerA, { title: 'A secret', group: null, modelId: null, messages: [], branchFrom: null });
    database.createThread(ownerB, { title: 'B secret', group: null, modelId: null, messages: [], branchFrom: null });

    const response = await GET(
      new Request('http://localhost/api/export', { headers: { cookie: guestCookie(ownerA) } }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Disposition')).toContain('attachment');
    const text = await response.text();
    expect(text).toContain('A secret');
    expect(text).not.toContain('B secret');
  });
});
