import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_PAGE_SIZE,
  MAX_AUDIT_ENTRIES,
  MAX_TITLE_LENGTH,
  REPOSITORY_SCHEMA_VERSION,
  ServerDatabase,
  parseThreadQuery,
  resetDatabase,
  summarizeLineDiff,
  tokenizeText,
} from '@/server/db/repository';
import { resetDbRateLimiters } from '@/server/db/request-owner';
import { GET as listThreads, POST as createThread } from '@/app/api/threads/route';
import {
  DELETE as deleteThread,
  GET as getThread,
  PATCH as patchThread,
} from '@/app/api/threads/[id]/route';
import { GET as listArtifacts, POST as createArtifact } from '@/app/api/artifacts/route';

/* -------------------------------------------------------------------------- */
/* Harness                                                                    */
/* -------------------------------------------------------------------------- */

interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
  headers: Headers;
}

const BASE = 'http://localhost:3000';

function jsonRequest(url: string, method: string, body?: unknown, headers = {}): Request {
  return new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function params(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

async function read(response: Response): Promise<ApiResponse> {
  return {
    status: response.status,
    body: (await response.json()) as Record<string, unknown>,
    headers: response.headers,
  };
}

async function list(query = ''): Promise<ApiResponse> {
  return read(await listThreads(new Request(`${BASE}/api/threads${query}`)));
}

async function create(body: unknown): Promise<ApiResponse> {
  return read(await createThread(jsonRequest(`${BASE}/api/threads`, 'POST', body)));
}

async function detail(id: string): Promise<ApiResponse> {
  return read(await getThread(new Request(`${BASE}/api/threads/${id}`), params(id)));
}

async function patch(id: string, body: unknown, headers = {}): Promise<ApiResponse> {
  return read(
    await patchThread(jsonRequest(`${BASE}/api/threads/${id}`, 'PATCH', body, headers), params(id)),
  );
}

async function remove(id: string): Promise<ApiResponse> {
  return read(
    await deleteThread(new Request(`${BASE}/api/threads/${id}`, { method: 'DELETE' }), params(id)),
  );
}

async function artifacts(query = ''): Promise<ApiResponse> {
  return read(await listArtifacts(new Request(`${BASE}/api/artifacts${query}`)));
}

async function addArtifact(body: unknown): Promise<ApiResponse> {
  return read(await createArtifact(jsonRequest(`${BASE}/api/artifacts`, 'POST', body)));
}

function errorCode(response: ApiResponse): unknown {
  return (response.body.error as Record<string, unknown> | undefined)?.code;
}

function itemsOf(response: ApiResponse): Array<Record<string, unknown>> {
  return response.body.items as Array<Record<string, unknown>>;
}

function idOf(response: ApiResponse): string {
  return (response.body.thread as Record<string, unknown>).id as string;
}

/** Seed three threads with distinct text so search and filters are testable. */
async function seedThreads() {
  const roadmap = await create({
    title: 'Product launch roadmap',
    group: 'Pinned',
    modelId: 'kavora-pro',
    messages: [
      { role: 'user', content: 'Help me plan the launch of our nebula analytics product.' },
      {
        role: 'assistant',
        content: 'Start with a focused four-week discovery cycle before the beta.',
        thoughts: ['Clarify the launch constraint'],
        status: 'complete',
      },
    ],
  });
  const writing = await create({
    title: 'Writing that sounds like me',
    group: 'Today',
    messages: [{ role: 'user', content: 'Make my project updates sound clearer and human.' }],
  });
  const mountain = await create({
    title: 'Weekend in the mountains',
    group: 'Previous 7 Days',
    modelId: 'light',
    messages: [{ role: 'user', content: 'Plan a slow weekend near the alpine trail.' }],
  });
  expect(roadmap.status).toBe(201);
  expect(writing.status).toBe(201);
  expect(mountain.status).toBe(201);
  return {
    roadmap: idOf(roadmap),
    writing: idOf(writing),
    mountain: idOf(mountain),
  };
}

beforeEach(() => {
  // A fresh memory-only repository per test: no /tmp writes, no cross-test rows.
  resetDatabase();
  resetDbRateLimiters();
});

afterEach(() => {
  resetDatabase();
  resetDbRateLimiters();
});

/* -------------------------------------------------------------------------- */
/* POST /api/threads                                                          */
/* -------------------------------------------------------------------------- */

describe('POST /api/threads', () => {
  it('creates a thread with an initial turn and returns 201', async () => {
    const response = await create({
      title: 'Review the API architecture',
      group: 'Pinned',
      modelId: 'pro',
      messages: [
        { role: 'user', content: 'How should we structure our API review?' },
        {
          role: 'assistant',
          content: 'Start with the consumer contract, then the error surface.',
          thoughts: ['Contract first'],
          status: 'complete',
          artifact: {
            title: 'api-contract.ts',
            language: 'typescript',
            code: 'export type Result<T> = { ok: true; data: T };',
          },
        },
      ],
    });

    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const thread = response.body.thread as Record<string, unknown>;
    expect(thread).toMatchObject({
      title: 'Review the API architecture',
      group: 'Pinned',
      modelId: 'kavora-pro',
      version: 1,
      messageCount: 2,
      artifactCount: 1,
      branchedFrom: null,
    });
    expect(typeof thread.id).toBe('string');
    expect(thread.createdAt).toBe(thread.updatedAt);

    const messages = response.body.messages as Array<Record<string, unknown>>;
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant']);
    expect(messages.map((message) => message.sequence)).toEqual([1, 2]);
    expect(messages.every((message) => message.threadId === thread.id)).toBe(true);

    const artifacts = response.body.artifacts as Array<Record<string, unknown>>;
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]).toMatchObject({
      title: 'api-contract.ts',
      language: 'typescript',
      category: 'TypeScript',
      revision: 1,
      version: 'v1',
      previousCode: null,
      threadId: thread.id,
    });
    expect(messages[1].artifactId).toBe(artifacts[0].id);
  });

  it('applies defaults for an empty thread and aliases legacy model ids', async () => {
    const response = await create({ title: 'Fresh thread', modelId: 'light' });
    expect(response.status).toBe(201);
    expect(response.body.thread).toMatchObject({
      title: 'Fresh thread',
      group: 'Today',
      modelId: 'kavora-light',
      messageCount: 0,
      artifactCount: 0,
    });
    expect(response.body.messages).toEqual([]);
    expect(response.body.artifacts).toEqual([]);
  });

  it('validates the payload field by field with 400 responses', async () => {
    const noTitle = await create({ group: 'Today' });
    expect(noTitle.status).toBe(400);
    expect(errorCode(noTitle)).toBe('VALIDATION_ERROR');
    expect((noTitle.body.error as { details: Array<{ path: string }> }).details).toContainEqual(
      expect.objectContaining({ path: 'title', code: 'required' }),
    );

    expect((await create({})).status).toBe(400);
    expect((await create({ title: '   ' })).status).toBe(400);
    expect((await create({ title: 'x'.repeat(MAX_TITLE_LENGTH + 1) })).status).toBe(400);
    expect((await create([])).status).toBe(400);
    expect((await create('not-an-object')).status).toBe(400);

    const badGroup = await create({ title: 'Grouped', group: 'Yesterday' });
    expect(badGroup.status).toBe(400);
    expect((badGroup.body.error as { details: unknown[] }).details).toContainEqual(
      expect.objectContaining({ path: 'group', code: 'invalid_value' }),
    );

    expect((await create({ title: 'Model', modelId: 'gpt-unknown' })).status).toBe(400);

    const badMessages = await create({ title: 'Messages', messages: [{ role: 'narrator' }] });
    expect(badMessages.status).toBe(400);
    const paths = (badMessages.body.error as { details: Array<{ path: string }> }).details.map(
      (issue) => issue.path,
    );
    expect(paths).toContain('messages[0].role');
    expect(paths).toContain('messages[0].content');

    expect((await create({ title: 'Too many', messages: 'nope' })).status).toBe(400);
    expect(
      (
        await create({
          title: 'Bad artifact',
          messages: [{ role: 'user', content: 'hi', artifact: { title: 'x' } }],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await create({
          title: 'Both artifact fields',
          messages: [
            { role: 'user', content: 'hi', artifactId: 'a', artifact: { title: 't', code: 'c' } },
          ],
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await create({
          title: 'Unknown artifact ref',
          messages: [{ role: 'user', content: 'hi', artifactId: 'missing-artifact' }],
        })
      ).status,
    ).toBe(400);
  });

  it('rejects malformed JSON with a 400 instead of throwing', async () => {
    const response = await createThread(
      new Request(`${BASE}/api/threads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{not json',
      }),
    );
    const parsed = await read(response);
    expect(parsed.status).toBe(400);
    expect((parsed.body.error as { details: Array<{ code: string }> }).details[0].code).toBe(
      'invalid_json',
    );
  });
});

/* -------------------------------------------------------------------------- */
/* GET /api/threads                                                           */
/* -------------------------------------------------------------------------- */

describe('GET /api/threads', () => {
  it('lists newest-first with counts and pagination metadata', async () => {
    const { roadmap } = await seedThreads();
    const response = await list();
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(response.body).toMatchObject({
      total: 3,
      hasMore: false,
      nextCursor: null,
      limit: DEFAULT_PAGE_SIZE,
      query: { q: '', group: null },
    });
    const items = itemsOf(response);
    expect(items).toHaveLength(3);
    // Newest first; ties on `updatedAt` fall back to the id for stable paging.
    expect(items.map((item) => item.title).sort()).toEqual([
      'Product launch roadmap',
      'Weekend in the mountains',
      'Writing that sounds like me',
    ]);
    const timestamps = items.map((item) => item.updatedAt as string);
    expect([...timestamps].sort().reverse()).toEqual(timestamps);
    const listed = items.find((item) => item.id === roadmap);
    expect(listed).toMatchObject({ messageCount: 2, artifactCount: 0 });
    expect(listed?.matchScore).toBeUndefined();
  });

  it('searches titles, message content, and thoughts with match metadata', async () => {
    const { roadmap } = await seedThreads();

    const byTitle = await list('?q=roadmap');
    expect(itemsOf(byTitle).map((item) => item.id)).toEqual([roadmap]);
    expect(itemsOf(byTitle)[0].snippet).toContain('roadmap');
    expect(Number(itemsOf(byTitle)[0].matchScore)).toBeGreaterThan(0);

    const byContent = await list('?q=nebula');
    expect(itemsOf(byContent).map((item) => item.title)).toEqual(['Product launch roadmap']);
    expect(String(itemsOf(byContent)[0].snippet)).toContain('nebula');

    const byThought = await list('?q=constraint');
    expect(itemsOf(byThought).map((item) => item.title)).toEqual(['Product launch roadmap']);

    const noMatch = await list('?q=quasar');
    expect(noMatch.status).toBe(200);
    expect(itemsOf(noMatch)).toEqual([]);
    expect(noMatch.body.total).toBe(0);

    // Search is case-insensitive and multi-term scoring still filters correctly.
    expect(itemsOf(await list('?q=ALPINE'))).toHaveLength(1);
    expect(itemsOf(await list('?q=launch%20nebula'))).toHaveLength(1);
    // Every term must match: "nebula" lives in one thread, "alpine" in another.
    expect(itemsOf(await list('?q=nebula%20alpine'))).toHaveLength(0);
    expect(itemsOf(await list('?q=nebula%20discovery'))).toHaveLength(1);
    expect(itemsOf(await list('?q=alpine%20trail'))).toHaveLength(1);
  });

  it('filters pinned groups case-insensitively and rejects unknown groups', async () => {
    await seedThreads();
    const pinned = await list('?group=Pinned');
    expect(pinned.status).toBe(200);
    expect(itemsOf(pinned).map((item) => item.title)).toEqual(['Product launch roadmap']);
    expect(itemsOf(await list('?group=today')).map((item) => item.title)).toEqual([
      'Writing that sounds like me',
    ]);
    expect(itemsOf(await list('?group=Previous%207%20Days'))).toHaveLength(1);

    const invalid = await list('?group=Yesterday');
    expect(invalid.status).toBe(400);
    expect(errorCode(invalid)).toBe('VALIDATION_ERROR');
    expect((invalid.body.error as { details: Array<{ path: string }> }).details[0].path).toBe(
      'group',
    );
  });

  it('paginates with an opaque cursor that is bound to the filters', async () => {
    await seedThreads();
    const first = await list('?limit=2');
    expect(itemsOf(first)).toHaveLength(2);
    expect(first.body.hasMore).toBe(true);
    expect(first.body.total).toBe(3);
    const cursor = first.body.nextCursor as string;
    expect(typeof cursor).toBe('string');
    expect(cursor.length).toBeGreaterThan(0);

    const second = await list(`?limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(itemsOf(second)).toHaveLength(1);
    expect(second.body.hasMore).toBe(false);
    expect(second.body.nextCursor).toBeNull();
    const firstIds = itemsOf(first).map((item) => item.id);
    const secondIds = itemsOf(second).map((item) => item.id);
    expect(secondIds.filter((id) => firstIds.includes(id))).toEqual([]);

    // A cursor from a different filter set must not silently return wrong rows.
    const mismatched = await list(`?limit=2&q=roadmap&cursor=${encodeURIComponent(cursor)}`);
    expect(mismatched.status).toBe(400);
    expect(errorCode(mismatched)).toBe('INVALID_CURSOR');

    const tampered = await list('?cursor=not-a-cursor');
    expect(tampered.status).toBe(400);
    expect(errorCode(tampered)).toBe('INVALID_CURSOR');
  });

  it('rejects invalid limit and over-long queries', async () => {
    expect((await list('?limit=0')).status).toBe(400);
    expect((await list('?limit=101')).status).toBe(400);
    expect((await list('?limit=abc')).status).toBe(400);
    expect((await list(`?q=${'x'.repeat(201)}`)).status).toBe(400);
    expect((await list('?limit=1')).status).toBe(200);
  });

  it('keeps pagination stable when a page is fully consumed', async () => {
    const ids: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const created = await create({ title: `Thread ${index}` });
      ids.push(idOf(created));
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const response: ApiResponse = await list(
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      seen.push(...itemsOf(response).map((item) => item.id as string));
      cursor = response.body.nextCursor as string | null;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(5);
    expect(new Set(seen).size).toBe(5);
    expect(new Set(seen)).toEqual(new Set(ids));
  });
});

/* -------------------------------------------------------------------------- */
/* GET /api/threads/[id]                                                      */
/* -------------------------------------------------------------------------- */

describe('GET /api/threads/[id]', () => {
  it('returns metadata, ordered history, and attached artifacts', async () => {
    const { roadmap } = await seedThreads();
    await patch(roadmap, {
      message: {
        role: 'assistant',
        content: 'Here is the roadmap as code.',
        artifact: {
          title: 'launch-plan.ts',
          language: 'typescript',
          code: 'export const phases = ["discover", "craft", "learn"];',
          summary: 'Four-week launch plan',
        },
      },
    });

    const response = await detail(roadmap);
    expect(response.status).toBe(200);
    expect(response.headers.get('ETag')).toBe('"2"');
    const thread = response.body.thread as Record<string, unknown>;
    expect(thread).toMatchObject({ id: roadmap, messageCount: 3, artifactCount: 1, version: 2 });
    const messages = response.body.messages as Array<Record<string, unknown>>;
    expect(messages).toHaveLength(3);
    expect(messages.map((message) => message.sequence)).toEqual([1, 2, 3]);
    expect(messages[2].content).toBe('Here is the roadmap as code.');

    const attached = response.body.artifacts as Array<Record<string, unknown>>;
    expect(attached).toHaveLength(1);
    expect(attached[0]).toMatchObject({
      title: 'launch-plan.ts',
      revision: 1,
      lineCount: 1,
      hasPreviousRevision: false,
    });
    expect(attached[0].previousCode).toBeUndefined();
    expect(messages[2].artifactId).toBe(attached[0].id);
  });

  it('persists the <thought> transcript and duration in the message metadata', async () => {
    const created = await create({
      title: 'Thought persistence',
      group: 'Today',
      modelId: 'kavora',
      messages: [
        { role: 'user', content: 'hi' },
        {
          role: 'assistant',
          content: 'Hey! How can I help?',
          thoughts: [],
          status: 'complete',
          thought: 'The user sent a simple greeting. A short, warm reply fits best here.',
          thoughtMs: 420,
        },
      ],
    });
    expect(created.status).toBe(201);
    const id = idOf(created);

    // Appended turns carry the transcript too (the post-stream sync path).
    const appended = await patch(id, {
      message: {
        role: 'assistant',
        content: 'Here is the answer.',
        thoughts: [],
        status: 'complete',
        thought: 'First check the edge cases.',
        thoughtMs: 1500,
      },
    });
    expect(appended.status).toBe(200);

    // A reload reads the transcript straight back out of the database.
    const response = await detail(id);
    expect(response.status).toBe(200);
    const messages = response.body.messages as Array<Record<string, unknown>>;
    expect(messages).toHaveLength(3);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: 'Hey! How can I help?',
      thought: 'The user sent a simple greeting. A short, warm reply fits best here.',
      thoughtMs: 420,
    });
    expect(messages[2]).toMatchObject({
      role: 'assistant',
      content: 'Here is the answer.',
      thought: 'First check the edge cases.',
      thoughtMs: 1500,
    });
  });

  it('returns 404 for unknown threads', async () => {
    const response = await detail('does-not-exist');
    expect(response.status).toBe(404);
    expect(errorCode(response)).toBe('THREAD_NOT_FOUND');
  });
});

/* -------------------------------------------------------------------------- */
/* PATCH /api/threads/[id]                                                    */
/* -------------------------------------------------------------------------- */

describe('PATCH /api/threads/[id]', () => {
  it('renames, re-groups, switches model, and bumps the version', async () => {
    const { writing } = await seedThreads();
    const renamed = await patch(writing, {
      title: 'Writing that sounds human',
      group: 'Pinned',
      modelId: 'kavora-pro',
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.thread).toMatchObject({
      id: writing,
      title: 'Writing that sounds human',
      group: 'Pinned',
      modelId: 'kavora-pro',
      version: 2,
      messageCount: 1,
    });

    const again = await patch(writing, { title: 'Even clearer writing' });
    expect((again.body.thread as Record<string, unknown>).version).toBe(3);

    expect(itemsOf(await list('?group=Pinned')).map((item) => item.id)).toEqual(
      expect.arrayContaining([writing]),
    );
  });

  it('appends message turns and keeps sequence numbers contiguous', async () => {
    const { mountain } = await seedThreads();
    const appended = await patch(mountain, {
      message: { role: 'assistant', content: 'Leave Sunday unplanned.', status: 'complete' },
    });
    expect(appended.status).toBe(200);
    const messages = appended.body.messages as Array<Record<string, unknown>>;
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatchObject({ sequence: 2, threadId: mountain, version: 1 });
    expect(appended.body.artifacts).toEqual([]);

    const batch = await patch(mountain, {
      messages: [
        { role: 'user', content: 'What should I pack?' },
        { role: 'assistant', content: 'Layers, water, and a paper map.' },
      ],
    });
    expect(batch.status).toBe(200);
    expect((batch.body.messages as unknown[]).length).toBe(2);

    const final = await detail(mountain);
    expect((final.body.messages as unknown[]).length).toBe(4);
    expect(
      (final.body.messages as Array<Record<string, unknown>>).map((message) => message.sequence),
    ).toEqual([1, 2, 3, 4]);
  });

  it('enforces optimistic concurrency through expectedVersion and If-Match', async () => {
    const { roadmap } = await seedThreads();
    const stale = await patch(roadmap, { title: 'Stale rename', expectedVersion: 99 });
    expect(stale.status).toBe(409);
    expect(errorCode(stale)).toBe('VERSION_CONFLICT');

    const current = await patch(roadmap, { title: 'Current rename', expectedVersion: 1 });
    expect(current.status).toBe(200);
    expect((current.body.thread as Record<string, unknown>).version).toBe(2);

    const ifMatchStale = await patch(roadmap, { title: 'Header rename' }, { 'If-Match': '"1"' });
    expect(ifMatchStale.status).toBe(409);

    const ifMatchFresh = await patch(roadmap, { title: 'Header rename' }, { 'If-Match': '2' });
    expect(ifMatchFresh.status).toBe(200);
    expect((ifMatchFresh.body.thread as Record<string, unknown>).title).toBe('Header rename');

    const malformed = await patch(roadmap, { title: 'Header rename' }, { 'If-Match': 'abc' });
    expect(malformed.status).toBe(400);
  });

  it('returns 400 for empty or invalid patches and 404 for unknown threads', async () => {
    const { roadmap } = await seedThreads();

    const empty = await patch(roadmap, {});
    expect(empty.status).toBe(400);
    expect(errorCode(empty)).toBe('VALIDATION_ERROR');
    expect((empty.body.error as { details: Array<{ code: string }> }).details[0].code).toBe(
      'empty_patch',
    );

    expect((await patch(roadmap, { title: '' })).status).toBe(400);
    expect((await patch(roadmap, { group: 'Someday' })).status).toBe(400);
    expect((await patch(roadmap, { modelId: 'unknown-model' })).status).toBe(400);
    expect((await patch(roadmap, { expectedVersion: 0, title: 'x' })).status).toBe(400);
    expect(
      (
        await patch(roadmap, {
          message: { role: 'user', content: 'a' },
          messages: [{ role: 'user', content: 'b' }],
        })
      ).status,
    ).toBe(400);
    expect((await patch(roadmap, { messages: [] })).status).toBe(400);
    expect((await patch(roadmap, { messages: [{ role: 'user', content: '' }] })).status).toBe(400);

    const missing = await patch('nope', { title: 'Ghost' });
    expect(missing.status).toBe(404);
    expect(errorCode(missing)).toBe('THREAD_NOT_FOUND');
  });
});

/* -------------------------------------------------------------------------- */
/* DELETE /api/threads/[id]                                                   */
/* -------------------------------------------------------------------------- */

describe('DELETE /api/threads/[id]', () => {
  it('deletes the thread and its messages while preserving artifacts', async () => {
    const created = await create({
      title: 'Disposable thread',
      messages: [
        {
          role: 'assistant',
          content: 'A stored artifact.',
          artifact: { title: 'snippet.ts', language: 'typescript', code: 'export const x = 1;' },
        },
      ],
    });
    const threadId = idOf(created);
    const artifactId = (
      (await detail(threadId)).body.artifacts as Array<Record<string, unknown>>
    )[0].id as string;

    const deleted = await remove(threadId);
    expect(deleted.status).toBe(200);
    expect(deleted.body).toMatchObject({
      deleted: true,
      threadId,
      messagesDeleted: 1,
      artifactsDetached: 1,
    });

    expect((await detail(threadId)).status).toBe(404);
    expect(itemsOf(await list()).map((item) => item.id)).not.toContain(threadId);

    const library = await artifacts();
    const preserved = itemsOf(library).find((item) => item.id === artifactId);
    expect(preserved).toMatchObject({ id: artifactId, threadId: null });
  });

  it('returns 404 for unknown or malformed ids', async () => {
    const missing = await remove('missing-thread');
    expect(missing.status).toBe(404);
    expect(errorCode(missing)).toBe('THREAD_NOT_FOUND');

    const blank = await remove('   ');
    expect(blank.status).toBe(400);
  });

  it('is idempotent-safe: the second delete is a 404', async () => {
    const created = await create({ title: 'Once only' });
    expect((await remove(idOf(created))).status).toBe(200);
    expect((await remove(idOf(created))).status).toBe(404);
  });
});

/* -------------------------------------------------------------------------- */
/* Thread branching                                                           */
/* -------------------------------------------------------------------------- */

describe('thread branching', () => {
  it('copies messages up to the branch point and links the source', async () => {
    const { roadmap } = await seedThreads();
    const source = await detail(roadmap);
    const sourceMessages = source.body.messages as Array<Record<string, unknown>>;

    const branch = await create({
      branchFrom: {
        threadId: roadmap,
        fromMessageId: sourceMessages[0].id,
        title: 'Launch branch',
      },
    });
    expect(branch.status).toBe(201);
    const thread = branch.body.thread as Record<string, unknown>;
    expect(thread).toMatchObject({
      title: 'Launch branch',
      group: 'Pinned',
      modelId: 'kavora-pro',
      messageCount: 1,
      branchedFrom: { threadId: roadmap, messageId: sourceMessages[0].id },
    });
    const copied = branch.body.messages as Array<Record<string, unknown>>;
    expect(copied).toHaveLength(1);
    expect(copied[0].content).toBe(sourceMessages[0].content);
    // Branch copies are new rows, not aliases of the source messages.
    expect(copied[0].id).not.toBe(sourceMessages[0].id);
    expect(copied[0].threadId).toBe(thread.id);

    const full = await create({ branchFrom: { threadId: roadmap } });
    expect((full.body.thread as Record<string, unknown>).messageCount).toBe(2);
    expect((full.body.thread as Record<string, unknown>).title).toBe(
      'Product launch roadmap · branch',
    );

    const before = (await list()).body.total;
    // A bad branch point is rejected without creating an orphan thread.
    const bad = await create({ branchFrom: { threadId: roadmap, fromMessageId: 'ghost' } });
    expect(bad.status).toBe(400);
    expect(errorCode(bad)).toBe('UNKNOWN_MESSAGE');
    expect((await list()).body.total).toBe(before);
    // The copy is searchable, and the source thread keeps its own messages.
    const branched = itemsOf(await list('?q=Launch%20branch'));
    expect(branched.map((item) => item.title)).toContain('Launch branch');
    expect((await detail(roadmap)).body.thread).toMatchObject({ messageCount: 2 });
  });
});

/* -------------------------------------------------------------------------- */
/* /api/artifacts                                                             */
/* -------------------------------------------------------------------------- */

describe('POST /api/artifacts', () => {
  it('stores a new artifact as v1 with inferred metadata', async () => {
    const response = await addArtifact({
      title: 'ledger-service.ts',
      language: 'TypeScript',
      code: 'export class Ledger {\n  entries: string[] = [];\n}',
      summary: 'Append-only execution ledger',
    });
    expect(response.status).toBe(201);
    const artifact = response.body.artifact as Record<string, unknown>;
    expect(artifact).toMatchObject({
      title: 'ledger-service.ts',
      language: 'TypeScript',
      category: 'TypeScript',
      revision: 1,
      version: 'v1',
      previousArtifactId: null,
      previousCode: null,
      threadId: null,
    });
    expect(response.body).toMatchObject({ lineCount: 3, revisionOf: null, diff: null });
  });

  it('creates a versioned revision that preserves previousCode and a diff', async () => {
    const first = await addArtifact({
      title: 'context-schema.sql',
      language: 'sql',
      code: 'create table turns (id uuid primary key);',
    });
    const v1 = (first.body.artifact as Record<string, unknown>).id as string;

    const second = await addArtifact({
      artifactId: v1,
      code: 'create table turns (\n  id uuid primary key,\n  role text not null\n);',
      summary: 'Roles added',
    });
    expect(second.status).toBe(200);
    const v2 = second.body.artifact as Record<string, unknown>;
    expect(v2).toMatchObject({
      revision: 2,
      version: 'v2',
      previousArtifactId: v1,
      previousCode: 'create table turns (id uuid primary key);',
      title: 'context-schema.sql',
      language: 'sql',
      category: 'SQL / Schema',
      summary: 'Roles added',
    });
    expect(v2.lineageId).toBe((first.body.artifact as Record<string, unknown>).lineageId);
    expect(second.body.revisionOf).toBe(v1);
    expect(second.body.diff).toMatchObject({
      previousLineCount: 1,
      currentLineCount: 4,
      removedLines: 1,
      addedLines: 4,
      unchangedLines: 0,
    });

    const third = await addArtifact({ artifactId: v2.id, code: 'create table turns ();' });
    expect((third.body.artifact as Record<string, unknown>).version).toBe('v3');
    expect((third.body.artifact as Record<string, unknown>).previousCode).toBe(v2.code);

    // The library defaults to the newest revision only.
    const latest = await artifacts();
    const lineage = itemsOf(latest).filter((item) => item.lineageId === v2.lineageId);
    expect(lineage).toHaveLength(1);
    expect(lineage[0]).toMatchObject({ revision: 3, version: 'v3', hasPreviousRevision: true });

    // Full history is available on request, newest first like every listing page.
    const history = itemsOf(await artifacts(`?includeHistory=true&q=context-schema`));
    expect(history.map((item) => item.version).sort()).toEqual(['v1', 'v2', 'v3']);
    const revisionOrder = history
      .filter((item) => item.lineageId === (v2 as Record<string, unknown>).lineageId)
      .map((item) => item.revision as number)
      .sort((a, b) => a - b);
    expect(revisionOrder).toEqual([1, 2, 3]);
    const lineageIds = new Set(history.map((item) => item.lineageId));
    expect(lineageIds.size).toBe(1);
  });

  it('rejects stale, unknown, and malformed revisions', async () => {
    const first = await addArtifact({ title: 'a.ts', code: 'const a = 1;' });
    const v1 = (first.body.artifact as Record<string, unknown>).id as string;

    const stale = await addArtifact({ artifactId: v1, code: 'const a = 2;', expectedRevision: 7 });
    expect(stale.status).toBe(409);
    expect(errorCode(stale)).toBe('REVISION_CONFLICT');

    await addArtifact({ artifactId: v1, code: 'const a = 3;', expectedRevision: 1 });

    const unknown = await addArtifact({ artifactId: 'ghost-artifact', code: 'x' });
    expect(unknown.status).toBe(404);
    expect(errorCode(unknown)).toBe('ARTIFACT_NOT_FOUND');
  });

  it('validates titles, code, language limits, and attachment targets', async () => {
    expect((await addArtifact({ code: 'x' })).status).toBe(400);
    expect((await addArtifact({ title: 'no code' })).status).toBe(400);
    expect((await addArtifact({ title: '  ', code: 'x' })).status).toBe(400);
    expect((await addArtifact({ title: 'x'.repeat(MAX_TITLE_LENGTH + 1), code: 'x' })).status).toBe(
      400,
    );
    expect((await addArtifact({ title: 'cat', code: 'x', category: 'Poetry' })).status).toBe(400);
    expect((await addArtifact({ title: 'lang', code: 'x', language: 'l'.repeat(61) })).status).toBe(
      400,
    );
    expect(
      (await addArtifact({ title: 'thread', code: 'x', threadId: 'missing-thread' })).status,
    ).toBe(404);
    expect(
      (await addArtifact({ title: 'message', code: 'x', messageId: 'missing-message' })).status,
    ).toBe(404);
    expect((await addArtifact([])).status).toBe(400);
  });

  it('attaches artifacts to a real thread and promotes revisions on its messages', async () => {
    const created = await create({
      title: 'Artifact host',
      messages: [
        { role: 'user', content: 'Save this snippet.' },
        { role: 'assistant', content: 'Saved it as an artifact.', status: 'complete' },
      ],
    });
    const threadId = idOf(created);
    const messageId = ((await detail(threadId)).body.messages as Array<Record<string, unknown>>)[1]
      .id as string;

    const attached = await addArtifact({
      title: 'snippet.ts',
      code: 'export const x = 1;',
      threadId,
      messageId,
    });
    expect(attached.status).toBe(201);
    const artifactId = (attached.body.artifact as Record<string, unknown>).id as string;

    const revised = await addArtifact({ artifactId, code: 'export const x = 2;' });
    expect(revised.status).toBe(200);

    const thread = await detail(threadId);
    const messages = thread.body.messages as Array<Record<string, unknown>>;
    const latestArtifactId = (revised.body.artifact as Record<string, unknown>).id as string;
    // The linked message now points at the newest revision of its artifact.
    const linked = messages.map((message) => message.artifactId);
    expect(linked).toContain(latestArtifactId);
    expect(linked).not.toContain(artifactId);
    const attachedNow = thread.body.artifacts as Array<Record<string, unknown>>;
    expect(attachedNow).toHaveLength(1);
    expect(attachedNow[0]).toMatchObject({ id: latestArtifactId, revision: 2, version: 'v2' });
  });
});

describe('GET /api/artifacts', () => {
  async function seedLibrary() {
    await addArtifact({
      title: 'ledger.ts',
      language: 'TypeScript',
      code: 'export const append = (x: unknown) => x;',
      summary: 'Execution ledger append helper',
    });
    await addArtifact({
      title: 'schema.sql',
      language: 'SQL',
      code: 'create table runs (id uuid primary key);',
    });
    await addArtifact({
      title: 'orchestrator-spec.md',
      language: 'Markdown',
      code: '# Orchestrator\n\nThe runner owns sequencing.',
      summary: 'Architecture outline for the nebula runner',
    });
  }

  it('filters by language, category, and query text', async () => {
    await seedLibrary();

    const all = await artifacts();
    expect(all.status).toBe(200);
    expect(all.headers.get('Cache-Control')).toBe('no-store');
    expect(all.body.total).toBe(3);
    expect(itemsOf(all)).toHaveLength(3);
    expect(itemsOf(all).every((item) => item.previousCode === undefined)).toBe(true);

    const byLanguage = await artifacts('?language=sql');
    expect(itemsOf(byLanguage).map((item) => item.title)).toEqual(['schema.sql']);

    const byCategory = await artifacts('?category=Architecture%20Spec');
    expect(itemsOf(byCategory).map((item) => item.title)).toEqual(['orchestrator-spec.md']);

    expect(itemsOf(await artifacts('?category=typescript')).map((item) => item.title)).toEqual([
      'ledger.ts',
    ]);

    const byQuery = await artifacts('?q=nebula');
    expect(itemsOf(byQuery).map((item) => item.title)).toEqual(['orchestrator-spec.md']);
    expect(String(itemsOf(byQuery)[0].snippet)).toContain('nebula');

    // Searching code bodies works too.
    expect(itemsOf(await artifacts('?q=append')).map((item) => item.title)).toEqual(['ledger.ts']);

    // Combined filters intersect.
    expect(itemsOf(await artifacts('?q=runner&language=markdown'))).toHaveLength(1);
    expect(itemsOf(await artifacts('?q=runner&category=TypeScript'))).toHaveLength(0);
    expect(itemsOf(await artifacts('?q=unfindable'))).toHaveLength(0);
  });

  it('validates filters, rejects unknown categories, and paginates', async () => {
    await seedLibrary();

    const badCategory = await artifacts('?category=Poetry');
    expect(badCategory.status).toBe(400);
    expect((badCategory.body.error as { details: Array<{ path: string }> }).details[0].path).toBe(
      'category',
    );
    expect((await artifacts('?includeHistory=maybe')).status).toBe(400);
    expect((await artifacts('?limit=0')).status).toBe(400);
    expect((await artifacts('?language=')).status).toBe(400);
    expect((await artifacts('?cursor=bad')).status).toBe(400);

    const first = await artifacts('?limit=2');
    expect(itemsOf(first)).toHaveLength(2);
    expect(first.body.hasMore).toBe(true);
    const cursor = first.body.nextCursor as string;
    const second = await artifacts(`?limit=2&cursor=${encodeURIComponent(cursor)}`);
    expect(itemsOf(second)).toHaveLength(1);
    expect(second.body.hasMore).toBe(false);
    expect(
      itemsOf(second)
        .map((item) => item.id)
        .filter((id) => itemsOf(first).some((item) => item.id === id)),
    ).toEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Repository internals                                                       */
/* -------------------------------------------------------------------------- */

describe('repository engine', () => {
  it('commits atomically: a failed message append leaves no partial rows', async () => {
    const database = resetDatabase();
    const created = database.createThread({
      title: 'Atomicity check',
      group: null,
      modelId: null,
      messages: [],
      branchFrom: null,
    });
    const before = database.stats();

    expect(() =>
      database.updateThread(created.thread.id, {
        title: null,
        group: null,
        modelId: null,
        expectedVersion: null,
        messages: [
          {
            role: 'user',
            content: 'valid first turn',
            thoughts: [],
            status: 'complete',
            artifact: null,
            artifactId: null,
          },
          {
            role: 'user',
            content: 'second turn',
            thoughts: [],
            status: 'complete',
            artifact: null,
            artifactId: 'missing-artifact',
          },
        ],
      }),
    ).toThrowError(/does not exist/);

    const after = database.stats();
    expect(after.messages).toBe(before.messages);
    expect(after.artifacts).toBe(before.artifacts);
    expect(after.walEntries).toBe(before.walEntries);
    expect(database.getThreadDetail(created.thread.id).thread.messageCount).toBe(0);
  });

  it('writes a validated JSON document to disk and reloads it', () => {
    const directory = mkdtempSync(join(tmpdir(), 'kavora-db-'));
    const file = join(directory, 'kavora-db.json');
    try {
      const writer = new ServerDatabase({ persistPath: file });
      const created = writer.createThread({
        title: 'Persisted thread',
        group: 'Pinned',
        modelId: 'kavora-pro',
        messages: [
          {
            role: 'user',
            content: 'Remember the alpine trail.',
            thoughts: [],
            status: 'complete',
            artifact: null,
            artifactId: null,
          },
        ],
        branchFrom: null,
      });
      writer.createArtifact({
        title: 'note.md',
        language: 'markdown',
        category: null,
        summary: null,
        code: '# Note',
        threadId: created.thread.id,
        messageId: null,
        artifactId: null,
        expectedRevision: null,
      });

      const document = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
      expect(document.schemaVersion).toBe(REPOSITORY_SCHEMA_VERSION);
      expect(Object.keys(document.state as Record<string, unknown>)).toContain('threads');

      const reader = new ServerDatabase({ persistPath: file });
      const stats = reader.stats();
      expect(stats.threads).toBe(1);
      expect(stats.messages).toBe(1);
      expect(stats.artifacts).toBe(1);
      expect(stats.persistence).toMatchObject({ enabled: true, path: file, lastError: null });
      expect(stats.indexes.threads).toBe(1);
      expect(reader.getThreadDetail(created.thread.id).messages[0].content).toBe(
        'Remember the alpine trail.',
      );

      // A corrupted document is ignored, never thrown at the request.
      writeFileSync(file, '{"schemaVersion":1,"state":{"threads":[]}}', 'utf8');
      const recovered = new ServerDatabase({ persistPath: file });
      expect(recovered.stats().threads).toBe(0);
      expect(recovered.stats().persistence.lastError).toContain('schema validation');

      writeFileSync(file, 'not json at all', 'utf8');
      const unreadable = new ServerDatabase({ persistPath: file });
      expect(unreadable.stats().threads).toBe(0);
      expect(unreadable.stats().persistence.lastError).not.toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('throws and rolls back a write when the configured persist path is unwritable', () => {
    // A regular file cannot be a parent directory, so persistence is guaranteed
    // to fail on every platform (unlike an arbitrary /proc path).
    const directory = mkdtempSync(join(tmpdir(), 'kavora-db-'));
    const blocker = join(directory, 'blocker');
    writeFileSync(blocker, 'not a directory', 'utf8');
    try {
      const database = new ServerDatabase({ persistPath: join(blocker, 'kavora-db.json') });
      let writeError: unknown;
      try {
        database.createThread({
          title: 'Must not report success',
          group: null,
          modelId: null,
          messages: [],
          branchFrom: null,
        });
      } catch (error) {
        writeError = error;
      }

      expect(writeError).toMatchObject({ status: 503, code: 'PERSISTENCE_FAILED' });
      const stats = database.stats();
      expect(stats.threads).toBe(0);
      expect(stats.persistence.enabled).toBe(true);
      expect(stats.persistence.lastError).not.toBeNull();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('caps the audit log and exposes newest-first pages', async () => {
    const database = resetDatabase();
    for (let index = 0; index < MAX_AUDIT_ENTRIES + 25; index += 1) {
      database.createThread({
        title: `Audit ${index}`,
        group: null,
        modelId: null,
        messages: [],
        branchFrom: null,
      });
    }
    const stats = database.stats();
    expect(stats.auditEntries).toBe(MAX_AUDIT_ENTRIES);
    expect(stats.walEntries).toBeLessThanOrEqual(250);
    expect(stats.indexes.threads).toBe(MAX_AUDIT_ENTRIES + 25);

    const page = database.getAuditLog({ limit: 5 });
    expect(page.items).toHaveLength(5);
    expect(page.total).toBe(MAX_AUDIT_ENTRIES);
    expect(page.items[0].action).toBe('thread.create');
    expect(page.items[0].detail.title).toBe(`Audit ${MAX_AUDIT_ENTRIES + 24}`);
    expect(page.items[0].id).not.toBe(page.items[1].id);
  });

  it('computes line diffs and tokenizes deterministically', () => {
    expect(summarizeLineDiff('a\nb\nc', 'a\nB\nc')).toEqual({
      addedLines: 1,
      removedLines: 1,
      unchangedLines: 2,
      previousLineCount: 3,
      currentLineCount: 3,
    });
    expect(summarizeLineDiff('', 'one\ntwo')).toMatchObject({
      addedLines: 2,
      removedLines: 0,
      previousLineCount: 0,
    });
    expect(summarizeLineDiff('same', 'same')).toMatchObject({ unchangedLines: 1, addedLines: 0 });
    expect(tokenizeText('Nebula, the Trail! a x')).toEqual(['nebula', 'the', 'trail']);
    expect(tokenizeText('')).toEqual([]);
  });

  it('handles a 4,000-line artifact revision with an edit-proportional diff', async () => {
    const original = Array.from(
      { length: 4000 },
      (_, index) => `export const value${index} = ${index};`,
    ).join('\n');
    const edited = original.replace('value2000 = 2000;', 'value2000 = 9999;');

    const created = await addArtifact({ title: 'bulk.ts', code: original });
    expect(created.status).toBe(201);
    const v1 = (created.body.artifact as Record<string, unknown>).id as string;

    const revised = await addArtifact({ artifactId: v1, code: edited });
    expect(revised.status).toBe(200);
    expect(revised.body.diff).toEqual({
      addedLines: 1,
      removedLines: 1,
      unchangedLines: 3999,
      previousLineCount: 4000,
      currentLineCount: 4000,
    });
    expect((revised.body.artifact as Record<string, unknown>).previousCode).toBe(original);
  });

  it('lets three concurrent clients make progress without lost writes', () => {
    const database = resetDatabase();
    const threadId = database.createThread({
      title: 'Contended',
      group: null,
      modelId: null,
      messages: [],
      branchFrom: null,
    }).thread.id;
    const clients = [1, 1, 1];
    let wins = 0;
    let conflicts = 0;
    for (let round = 0; round < 20; round += 1) {
      clients.forEach((known, client) => {
        try {
          const result = database.updateThread(threadId, {
            title: `client ${client} round ${round}`,
            group: null,
            modelId: null,
            messages: [],
            expectedVersion: known,
          });
          clients[client] = result.thread.version;
          wins += 1;
        } catch (error) {
          conflicts += 1;
          expect((error as { status?: number }).status).toBe(409);
          // Re-read the live version, exactly as a real client would.
          clients[client] = database.getThreadDetail(threadId).thread.version;
        }
      });
    }
    expect(wins + conflicts).toBe(60);
    expect(conflicts).toBeGreaterThan(0);
    expect(database.getThreadDetail(threadId).thread.version).toBe(wins + 1);
    // A permanently stale token can never overwrite the current row.
    expect(() =>
      database.updateThread(threadId, {
        title: 'stale',
        group: null,
        modelId: null,
        messages: [],
        expectedVersion: 1,
      }),
    ).toThrowError(/is at version/);
  });

  it('rejects invalid query parameters at the parser level', () => {
    expect(parseThreadQuery(new URLSearchParams('group=pinned&limit=5')).ok).toBe(true);
    const invalid = parseThreadQuery(new URLSearchParams('limit=-2&cursor='));
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.issues.map((issue) => issue.path)).toEqual(['limit', 'cursor']);
    }
  });
});
