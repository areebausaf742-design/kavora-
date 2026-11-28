import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DELETE, GET } from '@/app/api/artifacts/[id]/route';
import { getOwner } from '@/server/identity/owner';
import { resetDatabase } from '@/server/db/repository';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const BASE = 'http://localhost:3000/api/artifacts/';
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const request = (id: string, method: string, cookie?: string, ip = '203.0.113.9') =>
  new Request(BASE + encodeURIComponent(id), {
    method,
    headers: { 'x-vercel-forwarded-for': ip, ...(cookie ? { cookie } : {}) },
  });

let priorSecret: string | undefined;
beforeEach(() => {
  priorSecret = process.env.KAVORA_OWNER_SECRET;
  process.env.KAVORA_OWNER_SECRET = 'artifact-delete-route-test-secret';
  resetDatabase({ persistPath: null });
  resetRateLimitStore();
});
afterEach(() => {
  if (priorSecret === undefined) delete process.env.KAVORA_OWNER_SECRET;
  else process.env.KAVORA_OWNER_SECRET = priorSecret;
  resetRateLimitStore();
});

async function owner(): Promise<{ id: string; cookie: string }> {
  const response = await GET(request('not-found', 'GET'), context('not-found'));
  expect(response.status).toBe(404);
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  const id = (await getOwner(request('not-found', 'GET', cookie))).ownerId;
  return { id, cookie };
}

describe('DELETE /api/artifacts/[id]', () => {
  it('deletes all revisions for the signed owner, detaches messages, and cannot access another owner', async () => {
    const a = await owner();
    const b = await owner();
    expect(a.id).not.toBe(b.id);
    const db = resetDatabase({ persistPath: null });
    const createdThread = db.createThread(a.id, {
      title: 'Owned conversation',
      group: 'Today',
      modelId: 'kavora',
      branchFrom: null,
      messages: [
        {
          role: 'assistant',
          content: 'A file',
          thoughts: [],
          status: 'complete',
          artifactId: null,
          artifact: {
            title: 'file.ts',
            language: 'typescript',
            category: 'TypeScript',
            code: 'let x = 1',
            summary: '',
          },
        },
      ],
    });
    const first = createdThread.artifacts[0];
    const second = db.createArtifact(a.id, {
      artifactId: first.id,
      expectedRevision: 1,
      title: null,
      language: null,
      category: null,
      summary: null,
      code: 'let x = 2',
      threadId: null,
      messageId: null,
    }).artifact;
    expect((await DELETE(request(second.id, 'DELETE', b.cookie), context(second.id))).status).toBe(
      404,
    );
    expect((await GET(request(second.id, 'GET', b.cookie), context(second.id))).status).toBe(404);
    const response = await DELETE(request(second.id, 'DELETE', a.cookie), context(second.id));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      deleted: true,
      revisionsDeleted: 2,
      messagesDetached: 1,
    });
    expect(db.getThreadDetail(a.id, createdThread.thread.id).messages[0].artifactId).toBeNull();
    expect(
      db.listArtifacts(a.id, {
        q: '',
        category: null,
        language: null,
        includeHistory: true,
        limit: 100,
        cursor: null,
      }).items,
    ).toHaveLength(0);
    expect((await DELETE(request(first.id, 'DELETE', a.cookie), context(first.id))).status).toBe(
      404,
    );
  });

  it('limits by verified client IP even when every request omits the owner cookie', async () => {
    const db = resetDatabase({ persistPath: null });
    const artifact = db.createArtifact('an-owner', {
      artifactId: null,
      expectedRevision: null,
      title: 'Keep',
      language: 'text',
      category: 'Text',
      summary: null,
      code: 'Safe',
      threadId: null,
      messageId: null,
    }).artifact;
    // Omitted cookies yield fresh identities, but the same verified IP exhausts its quota.
    let last!: Response;
    for (let i = 0; i < 31; i++)
      last = await DELETE(
        request(artifact.id, 'DELETE', undefined, '192.0.2.77'),
        context(artifact.id),
      );
    expect(last.status).toBe(429);
    expect((await last.json()).error.code).toBe('RATE_LIMITED');
    expect(last.headers.get('retry-after')).toBeTruthy();
    expect(db.getArtifact('an-owner', artifact.id).id).toBe(artifact.id);
  });

  it('rejects invalid IDs without mutating any records', async () => {
    const a = await owner();
    expect((await DELETE(request('', 'DELETE', a.cookie), context(''))).status).toBe(400);
    expect(
      (await GET(request('x'.repeat(201), 'GET', a.cookie), context('x'.repeat(201)))).status,
    ).toBe(400);
  });
});
