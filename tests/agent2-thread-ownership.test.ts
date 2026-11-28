import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as listArtifacts, POST as createArtifact } from '@/app/api/artifacts/route';
import {
  DELETE as deleteThread,
  GET as getThread,
  PATCH as patchThread,
} from '@/app/api/threads/[id]/route';
import { GET as listThreads, POST as createThread } from '@/app/api/threads/route';
import { getDatabase, resetDatabase } from '@/server/db/repository';
import { resetDbRateLimiters } from '@/server/db/request-owner';

const BASE = 'http://localhost:3000';

function cookiePair(response: Response): string {
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie?.startsWith('kavora_owner=')) throw new Error('Expected an owner cookie.');
  return cookie;
}

function ownerIdFromCookie(cookie: string): string {
  const value = cookie.slice('kavora_owner='.length);
  const ownerId = value.split('.')[0];
  if (!ownerId) throw new Error('Expected an owner id in the signed cookie.');
  return ownerId;
}

function request(url: string, method: string, body?: unknown, cookie?: string): Request {
  const headers = new Headers();
  if (body !== undefined) headers.set('content-type', 'application/json');
  if (cookie) headers.set('cookie', cookie);
  return new Request(url, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function routeParams(id: string): { params: { id: string } } {
  return { params: { id } };
}

async function createOwnedThread(title: string, bodyOwnerId?: string, messages: unknown[] = []) {
  const response = await createThread(
    request(`${BASE}/api/threads`, 'POST', { title, ownerId: bodyOwnerId, messages }),
  );
  expect(response.status).toBe(201);
  const payload = (await response.json()) as {
    thread: { id: string };
    messages: Array<{ id: string; content: string }>;
  };
  return {
    response,
    threadId: payload.thread.id,
    messages: payload.messages,
    cookie: cookiePair(response),
  };
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
  vi.stubEnv('KAVORA_OWNER_SECRET', 'agent2-owner-test-secret');
  resetDatabase();
  resetDbRateLimiters();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetDatabase();
  resetDbRateLimiters();
});

describe('thread and artifact owner isolation', () => {
  it("returns another owner's thread as 404 for list, read, update, append, and delete", async () => {
    const ownerB = await createOwnedThread('Owner B private thread', undefined, [
      { role: 'user', content: 'Owner B secret message' },
    ]);
    const ownerA = await createOwnedThread('Owner A thread', ownerIdFromCookie(ownerB.cookie));

    const ownerAList = await listThreads(
      request(
        `${BASE}/api/threads?ownerId=${ownerIdFromCookie(ownerB.cookie)}`,
        'GET',
        undefined,
        ownerA.cookie,
      ),
    );
    const ownerAItems = (await ownerAList.json()) as { items: Array<{ id: string }> };
    expect(ownerAItems.items.map((item) => item.id)).toEqual([ownerA.threadId]);
    const ownerASearch = await listThreads(
      request(`${BASE}/api/threads?q=private`, 'GET', undefined, ownerA.cookie),
    );
    expect((await ownerASearch.json()).items).toEqual([]);
    const branchForeign = await createThread(
      request(
        `${BASE}/api/threads`,
        'POST',
        { branchFrom: { threadId: ownerB.threadId, fromMessageId: null } },
        ownerA.cookie,
      ),
    );
    expect(branchForeign.status).toBe(404);

    const ownerBReadA = await getThread(
      request(`${BASE}/api/threads/${ownerA.threadId}`, 'GET', undefined, ownerB.cookie),
      routeParams(ownerA.threadId),
    );
    expect(ownerBReadA.status).toBe(404);

    const readForeign = await getThread(
      request(`${BASE}/api/threads/${ownerB.threadId}`, 'GET', undefined, ownerA.cookie),
      routeParams(ownerB.threadId),
    );
    expect(readForeign.status).toBe(404);

    const updateForeign = await patchThread(
      request(
        `${BASE}/api/threads/${ownerB.threadId}`,
        'PATCH',
        { title: 'stolen edit' },
        ownerA.cookie,
      ),
      routeParams(ownerB.threadId),
    );
    expect(updateForeign.status).toBe(404);

    const appendForeign = await patchThread(
      request(
        `${BASE}/api/threads/${ownerB.threadId}`,
        'PATCH',
        { message: { role: 'user', content: 'unauthorized append' } },
        ownerA.cookie,
      ),
      routeParams(ownerB.threadId),
    );
    expect(appendForeign.status).toBe(404);

    const deleteForeign = await deleteThread(
      request(`${BASE}/api/threads/${ownerB.threadId}`, 'DELETE', undefined, ownerA.cookie),
      routeParams(ownerB.threadId),
    );
    expect(deleteForeign.status).toBe(404);

    const ownerBList = await listThreads(
      request(`${BASE}/api/threads`, 'GET', undefined, ownerB.cookie),
    );
    const ownerBItems = (await ownerBList.json()) as { items: Array<{ id: string }> };
    expect(ownerBItems.items.map((item) => item.id)).toEqual([ownerB.threadId]);
    const ownerBStillExists = await getThread(
      request(`${BASE}/api/threads/${ownerB.threadId}`, 'GET', undefined, ownerB.cookie),
      routeParams(ownerB.threadId),
    );
    expect(ownerBStillExists.status).toBe(200);
  });

  it('filters artifacts and returns 404 when another owner reads or revises one', async () => {
    const ownerB = await createOwnedThread('Owner B thread', undefined, [
      { role: 'user', content: 'Owner B private message' },
    ]);
    const ownerA = await createOwnedThread('Owner A thread');
    const ownerBArtifactResponse = await createArtifact(
      request(
        `${BASE}/api/artifacts`,
        'POST',
        {
          title: 'owner-b.ts',
          code: 'export const privateValue = true;',
          ownerId: ownerIdFromCookie(ownerA.cookie),
        },
        ownerB.cookie,
      ),
    );
    expect(ownerBArtifactResponse.status).toBe(201);
    const ownerBArtifact = (await ownerBArtifactResponse.json()) as {
      artifact: { id: string };
    };
    const ownerAArtifactResponse = await createArtifact(
      request(
        `${BASE}/api/artifacts`,
        'POST',
        { title: 'owner-a.ts', code: 'export const own = 1;' },
        ownerA.cookie,
      ),
    );
    expect(ownerAArtifactResponse.status).toBe(201);
    const ownerAArtifact = (await ownerAArtifactResponse.json()) as {
      artifact: { id: string };
    };

    const ownerAList = await listArtifacts(
      request(`${BASE}/api/artifacts`, 'GET', undefined, ownerA.cookie),
    );
    const ownerAItems = (await ownerAList.json()) as { items: Array<{ id: string }> };
    expect(ownerAItems.items.map((item) => item.id)).toEqual([ownerAArtifact.artifact.id]);
    const ownerASearch = await listArtifacts(
      request(`${BASE}/api/artifacts?q=privateValue`, 'GET', undefined, ownerA.cookie),
    );
    expect((await ownerASearch.json()).items).toEqual([]);

    const foreignThreadArtifact = await createArtifact(
      request(
        `${BASE}/api/artifacts`,
        'POST',
        { title: 'foreign-thread.ts', code: 'export {}', threadId: ownerB.threadId },
        ownerA.cookie,
      ),
    );
    const foreignMessageArtifact = await createArtifact(
      request(
        `${BASE}/api/artifacts`,
        'POST',
        { title: 'foreign-message.ts', code: 'export {}', messageId: ownerB.messages[0].id },
        ownerA.cookie,
      ),
    );
    expect(foreignThreadArtifact.status).toBe(404);
    expect(foreignMessageArtifact.status).toBe(404);

    const reviseForeign = await createArtifact(
      request(
        `${BASE}/api/artifacts`,
        'POST',
        { artifactId: ownerBArtifact.artifact.id, code: 'export const privateValue = false;' },
        ownerA.cookie,
      ),
    );
    expect(reviseForeign.status).toBe(404);
    const reviseOwnerAFromB = await createArtifact(
      request(
        `${BASE}/api/artifacts`,
        'POST',
        { artifactId: ownerAArtifact.artifact.id, code: 'export const own = 2;' },
        ownerB.cookie,
      ),
    );
    expect(reviseOwnerAFromB.status).toBe(404);

    const database = getDatabase();
    const ownerAId = ownerIdFromCookie(ownerA.cookie);
    const ownerBId = ownerIdFromCookie(ownerB.cookie);
    expect(database.getArtifact(ownerAId, ownerAArtifact.artifact.id).ownerId).toBe(ownerAId);
    expect(() => database.getArtifact(ownerAId, ownerBArtifact.artifact.id)).toThrowError(
      /was not found/,
    );
    expect(() => database.getArtifactHistory(ownerAId, ownerBArtifact.artifact.id)).toThrowError(
      /was not found/,
    );
    expect(() => database.getArtifact(ownerBId, ownerAArtifact.artifact.id)).toThrowError(
      /was not found/,
    );
    expect(database.getArtifact(ownerBId, ownerBArtifact.artifact.id).ownerId).toBe(ownerBId);

    const ownerBThreadStillExists = await getThread(
      request(`${BASE}/api/threads/${ownerB.threadId}`, 'GET', undefined, ownerB.cookie),
      routeParams(ownerB.threadId),
    );
    expect(ownerBThreadStillExists.status).toBe(200);
  });
});
