import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { GET, POST } from '@/app/api/memories/route';
import { createMemory, resetSettingsStoreForTests } from '@/server/settings/store';

const DEV_SECRET = 'kavora-dev-owner-secret-not-for-production';

function guestCookie(ownerId: string): string {
  const expiresAt = Date.now() + 365 * 24 * 60 * 60 * 1000;
  const sig = createHmac('sha256', DEV_SECRET).update(`${ownerId}.${expiresAt}`).digest('hex');
  return `kv_guest=${ownerId}.${expiresAt}.${sig}`;
}

function postMemory(ownerId: string, body: unknown): Request {
  return new Request('http://localhost/api/memories', {
    method: 'POST',
    headers: { cookie: guestCookie(ownerId), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

function getMemories(ownerId: string): Request {
  return new Request('http://localhost/api/memories', {
    headers: { cookie: guestCookie(ownerId) },
  });
}

beforeEach(() => {
  resetSettingsStoreForTests();
});

describe('memories limits', () => {
  it('trims and creates a memory', async () => {
    const owner = 'memories-owner-1';
    const response = await POST(postMemory(owner, { text: '  likes tea  ' }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as { memory: { text: string } };
    expect(body.memory.text).toBe('likes tea');
  });

  it('rejects empty and over-long text', async () => {
    const owner = 'memories-owner-2';
    const empty = await POST(postMemory(owner, { text: '   ' }));
    expect(empty.status).toBe(400);
    const long = await POST(postMemory(owner, { text: 'x'.repeat(501) }));
    expect(long.status).toBe(400);
  });

  it('returns the existing memory with 200 on exact duplicates', async () => {
    const owner = 'memories-owner-3';
    const first = await POST(postMemory(owner, { text: 'duplicate me' }));
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { memory: { id: string } };
    const second = await POST(postMemory(owner, { text: 'duplicate me' }));
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { memory: { id: string } };
    expect(secondBody.memory.id).toBe(firstBody.memory.id);
    const list = await GET(getMemories(owner));
    const listBody = (await list.json()) as { memories: unknown[] };
    expect(listBody.memories).toHaveLength(1);
  });

  it('enforces the 200-memory cap with invalid_input', async () => {
    const owner = 'memories-owner-4';
    for (let i = 0; i < 200; i += 1) {
      await createMemory(owner, `memory ${i}`, 'user');
    }
    const over = await POST(postMemory(owner, { text: 'one too many' }));
    expect(over.status).toBe(400);
    const body = (await over.json()) as { error: { code: string } };
    expect(body.error.code).toBe('invalid_input');
  });
});
