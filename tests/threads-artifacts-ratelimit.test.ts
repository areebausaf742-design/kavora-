// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET as listArtifacts, POST as createArtifact } from '@/app/api/artifacts/route';
import {
  DELETE as deleteThread,
  GET as getThread,
  PATCH as patchThread,
} from '@/app/api/threads/[id]/route';
import { GET as listThreads, POST as createThread } from '@/app/api/threads/route';
import { getDatabase, resetDatabase } from '@/server/db/repository';
import {
  DB_READ_IP_RATE_LIMIT,
  DB_READ_OWNER_RATE_LIMIT,
  DB_WRITE_IP_RATE_LIMIT,
  DB_WRITE_OWNER_RATE_LIMIT,
  MAX_ARTIFACTS_PER_OWNER,
  MAX_ARTIFACT_REVISIONS_PER_OWNER,
  MAX_THREADS_PER_OWNER,
  checkOwnerArtifactQuota,
  dbReadIpRateLimiter,
  dbReadOwnerRateLimiter,
  dbWriteIpRateLimiter,
  dbWriteOwnerRateLimiter,
  resetDbRateLimiters,
  resolveRateLimitOperation,
  withRequestOwner,
} from '@/server/db/request-owner';

const BASE = 'http://localhost:3000';
const OWNER_SECRET = 'threads-artifacts-ratelimit-test-secret';

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    ip?: string;
    headers?: Record<string, string>;
    cookie?: string;
  } = {},
): Request {
  const method = options.method ?? 'GET';
  const headers = new Headers(options.headers);
  if (options.ip !== undefined) {
    headers.set('x-real-ip', options.ip);
  }
  if (options.cookie) {
    headers.set('cookie', options.cookie);
  }
  if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
  }
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

function extractCookiePair(response: Response): string {
  const pair = response.headers.get('set-cookie')?.split(';')[0];
  if (!pair?.startsWith('kavora_owner=')) {
    throw new Error('Expected signed kavora_owner cookie.');
  }
  return pair;
}

function ownerIdFromCookie(cookie: string): string {
  const raw = cookie.slice('kavora_owner='.length);
  const ownerId = raw.split('.')[0];
  if (!ownerId) throw new Error('Expected owner id in cookie.');
  return ownerId;
}

function routeParams(id: string): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id }) };
}

async function expectRateLimited429(response: Response, expectedLimit: number) {
  expect(response.status).toBe(429);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(response.headers.get('X-RateLimit-Limit')).toBe(String(expectedLimit));
  expect(response.headers.get('X-RateLimit-Remaining')).toBe('0');
  expect(Number(response.headers.get('X-RateLimit-Reset'))).toBeGreaterThan(0);
  expect(Number(response.headers.get('Retry-After'))).toBeGreaterThanOrEqual(1);
  const body = (await response.json()) as {
    error: { code: string; message: string; resetAt: number };
  };
  expect(body.error.code).toBe('RATE_LIMITED');
  expect(typeof body.error.message).toBe('string');
  expect(body.error.resetAt).toBeGreaterThan(0);
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_OWNER_SECRET', OWNER_SECRET);
  resetDatabase();
  resetDbRateLimiters();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetDatabase();
  resetDbRateLimiters();
});

describe('distributed async rate-limit invocation across all thread and artifact operations', () => {
  it('invokes distributed checkAsync on read and write limiters for GET, POST, PATCH, PUT, and DELETE', async () => {
    const readIpSpy = vi.spyOn(dbReadIpRateLimiter, 'checkAsync');
    const readOwnerSpy = vi.spyOn(dbReadOwnerRateLimiter, 'checkAsync');
    const writeIpSpy = vi.spyOn(dbWriteIpRateLimiter, 'checkAsync');
    const writeOwnerSpy = vi.spyOn(dbWriteOwnerRateLimiter, 'checkAsync');

    const ip = '198.51.100.10';

    // POST /api/threads (write)
    const createdRes = await createThread(
      makeRequest('/api/threads', { method: 'POST', ip, body: { title: 'Rate limited thread' } }),
    );
    expect(createdRes.status).toBe(201);
    const cookie = extractCookiePair(createdRes);
    const ownerId = ownerIdFromCookie(cookie);
    const threadId = ((await createdRes.json()) as { thread: { id: string } }).thread.id;
    expect(writeIpSpy).toHaveBeenLastCalledWith(ip);
    expect(writeOwnerSpy).toHaveBeenLastCalledWith(ownerId);

    // GET /api/threads (read)
    const listRes = await listThreads(makeRequest('/api/threads', { method: 'GET', ip, cookie }));
    expect(listRes.status).toBe(200);
    expect(readIpSpy).toHaveBeenLastCalledWith(ip);
    expect(readOwnerSpy).toHaveBeenLastCalledWith(ownerId);

    // GET /api/threads/[id] (read)
    const detailRes = await getThread(
      makeRequest(`/api/threads/${threadId}`, { method: 'GET', ip, cookie }),
      routeParams(threadId),
    );
    expect(detailRes.status).toBe(200);
    expect(readIpSpy).toHaveBeenCalledTimes(2);
    expect(readOwnerSpy).toHaveBeenCalledTimes(2);

    // PATCH /api/threads/[id] (write)
    const patchRes = await patchThread(
      makeRequest(`/api/threads/${threadId}`, {
        method: 'PATCH',
        ip,
        cookie,
        body: { title: 'Renamed thread' },
      }),
      routeParams(threadId),
    );
    expect(patchRes.status).toBe(200);
    expect(writeIpSpy).toHaveBeenCalledTimes(2);
    expect(writeOwnerSpy).toHaveBeenCalledTimes(2);

    // POST /api/artifacts (write)
    const artifactRes = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'spec.ts', code: 'export const ok = true;' },
      }),
    );
    expect(artifactRes.status).toBe(201);
    expect(writeIpSpy).toHaveBeenCalledTimes(3);
    expect(writeOwnerSpy).toHaveBeenCalledTimes(3);

    // GET /api/artifacts (read)
    const listArtifactsRes = await listArtifacts(
      makeRequest('/api/artifacts', { method: 'GET', ip, cookie }),
    );
    expect(listArtifactsRes.status).toBe(200);
    expect(readIpSpy).toHaveBeenCalledTimes(3);
    expect(readOwnerSpy).toHaveBeenCalledTimes(3);

    // PUT via withRequestOwner (write classification)
    expect(resolveRateLimitOperation('PUT')).toBe('write');
    const putRes = await withRequestOwner(
      makeRequest(`/api/threads/${threadId}`, { method: 'PUT', ip, cookie }),
      async () => Response.json({ ok: true }),
    );
    expect(putRes.status).toBe(200);
    expect(writeIpSpy).toHaveBeenCalledTimes(4);
    expect(writeOwnerSpy).toHaveBeenCalledTimes(4);

    // DELETE /api/threads/[id] (write)
    const deleteRes = await deleteThread(
      makeRequest(`/api/threads/${threadId}`, { method: 'DELETE', ip, cookie }),
      routeParams(threadId),
    );
    expect(deleteRes.status).toBe(200);
    expect(writeIpSpy).toHaveBeenCalledTimes(5);
    expect(writeOwnerSpy).toHaveBeenCalledTimes(5);
  });

  it('uses Upstash distributed Redis EVAL for both IP and owner checks and skips DB when throttled', async () => {
    const upstashUrl = 'https://redis.test.upstash.io';
    const upstashToken = 'upstash-test-token';
    const supabaseUrl = 'https://db.test.supabase.co';
    vi.stubEnv('UPSTASH_REDIS_REST_URL', upstashUrl);
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', upstashToken);
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', supabaseUrl);
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'supabase-test-service-key');

    const counters = new Map<string, number>();
    const upstashKeys: string[] = [];
    const supabaseCalls: string[] = [];

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === upstashUrl) {
        expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${upstashToken}`);
        const command = JSON.parse(String(init?.body ?? '[]')) as unknown[];
        expect(command[0]).toBe('EVAL');
        const key = String(command[3]);
        expect(key).toMatch(/^kavora:rl:db-(?:read|write)-(?:ip|owner):.+:\d+$/);
        upstashKeys.push(key);
        // Strip the trailing window timestamp in the mock counter map so the
        // test cannot flake if execution straddles a 60-second clock boundary.
        const logicalKey = key.replace(/:\d+$/, '');
        const nextCount = (counters.get(logicalKey) ?? 0) + 1;
        counters.set(logicalKey, nextCount);
        return Response.json({ result: [nextCount, 60_000] });
      }
      if (url.startsWith(supabaseUrl)) {
        supabaseCalls.push(url);
        if (url.includes('/kavora_repository_versions')) {
          return Response.json([]);
        }
        return new Response('[]', {
          status: 200,
          headers: { 'Content-Type': 'application/json', 'Content-Range': '*/0' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    // 1. Allowed request hits Upstash for IP + Owner, then queries Supabase.
    const allowed = await listThreads(makeRequest('/api/threads', { ip: '203.0.113.55' }));
    expect(allowed.status).toBe(200);
    expect(upstashKeys).toHaveLength(2);
    expect(upstashKeys[0]).toContain(':db-read-ip:203.0.113.55:');
    expect(upstashKeys[1]).toContain(':db-read-owner:');
    expect(supabaseCalls.length).toBeGreaterThan(0);

    // 2. Simulate an exhausted IP bucket in Upstash: request must return 429
    //    immediately without issuing a cookie or calling Supabase at all.
    supabaseCalls.length = 0;
    upstashKeys.length = 0;
    counters.set('kavora:rl:db-write-ip:203.0.113.56', DB_WRITE_IP_RATE_LIMIT);

    const blockedByIp = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip: '203.0.113.56',
        body: { title: 'Blocked before DB' },
      }),
    );
    await expectRateLimited429(blockedByIp, DB_WRITE_IP_RATE_LIMIT);
    expect(blockedByIp.headers.get('set-cookie')).toBeNull();
    expect(upstashKeys).toHaveLength(1);
    expect(upstashKeys[0]).toContain(':db-write-ip:203.0.113.56:');
    expect(supabaseCalls).toHaveLength(0);

    // 3. Simulate an exhausted Owner bucket in Upstash from a fresh IP:
    //    request must return 429 without calling Supabase at all.
    const cookie = extractCookiePair(allowed);
    const ownerId = ownerIdFromCookie(cookie);
    supabaseCalls.length = 0;
    upstashKeys.length = 0;
    counters.set(
      `kavora:rl:db-write-owner:${encodeURIComponent(ownerId)}`,
      DB_WRITE_OWNER_RATE_LIMIT,
    );

    const blockedByOwner = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip: '203.0.113.57',
        cookie,
        body: { title: 'blocked.ts', code: 'export {}' },
      }),
    );
    await expectRateLimited429(blockedByOwner, DB_WRITE_OWNER_RATE_LIMIT);
    expect(upstashKeys).toHaveLength(2);
    expect(upstashKeys[0]).toContain(':db-write-ip:203.0.113.57:');
    expect(upstashKeys[1]).toContain(`:db-write-owner:${encodeURIComponent(ownerId)}:`);
    expect(supabaseCalls).toHaveLength(0);
  });
});

describe('IP-based throttling for cookie-omitting anonymous callers', () => {
  it('throttles callers omitting the owner cookie on every write request by verified IP', async () => {
    const attackerIp = '198.51.100.42';
    const seenOwnerIds = new Set<string>();

    for (let i = 0; i < DB_WRITE_IP_RATE_LIMIT; i += 1) {
      // Omit cookie on every single request AND spoof x-forwarded-for to try bypassing.
      const res = await createThread(
        makeRequest('/api/threads', {
          method: 'POST',
          headers: {
            'x-vercel-forwarded-for': `${attackerIp}, 10.0.0.1`,
            'x-forwarded-for': `spoofed-${i}.invalid`,
          },
          body: { title: `Anonymous flood ${i}` },
        }),
      );
      expect(res.status).toBe(201);
      seenOwnerIds.add(ownerIdFromCookie(extractCookiePair(res)));
    }

    // Confirm every request actually minted a distinct ownerId (proving IP, not owner, throttled it).
    expect(seenOwnerIds.size).toBe(DB_WRITE_IP_RATE_LIMIT);

    // Next write across ANY thread/artifact mutation endpoint from the same IP is 429.
    const blockedThread = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        headers: {
          'x-vercel-forwarded-for': `${attackerIp}, 10.0.0.1`,
          'x-forwarded-for': 'brand-new-spoof.invalid',
        },
        body: { title: 'Should be blocked' },
      }),
    );
    await expectRateLimited429(blockedThread, DB_WRITE_IP_RATE_LIMIT);
    // IP check rejected before getOwner(), so no fresh owner cookie was minted.
    expect(blockedThread.headers.get('set-cookie')).toBeNull();

    const blockedArtifact = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        headers: { 'x-vercel-forwarded-for': attackerIp },
        body: { title: 'blocked.ts', code: 'const x = 1;' },
      }),
    );
    await expectRateLimited429(blockedArtifact, DB_WRITE_IP_RATE_LIMIT);

    const blockedPatch = await patchThread(
      makeRequest('/api/threads/any-id', {
        method: 'PATCH',
        headers: { 'x-vercel-forwarded-for': attackerIp },
        body: { title: 'nope' },
      }),
      routeParams('any-id'),
    );
    await expectRateLimited429(blockedPatch, DB_WRITE_IP_RATE_LIMIT);

    const blockedDelete = await deleteThread(
      makeRequest('/api/threads/any-id', {
        method: 'DELETE',
        headers: { 'x-vercel-forwarded-for': attackerIp },
      }),
      routeParams('any-id'),
    );
    await expectRateLimited429(blockedDelete, DB_WRITE_IP_RATE_LIMIT);

    // A different verified IP still has its own fresh write bucket.
    const differentIp = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        headers: { 'x-vercel-forwarded-for': '198.51.100.99' },
        body: { title: 'Allowed from fresh IP' },
      }),
    );
    expect(differentIp.status).toBe(201);
  });

  it('throttles callers omitting the owner cookie on repeated GET reads by IP', async () => {
    const ip = '198.51.100.77';

    for (let i = 0; i < DB_READ_IP_RATE_LIMIT; i += 1) {
      const res =
        i % 2 === 0
          ? await listThreads(makeRequest('/api/threads', { ip }))
          : await listArtifacts(makeRequest('/api/artifacts', { ip }));
      expect(res.status).toBe(200);
    }

    const blockedThreads = await listThreads(makeRequest('/api/threads', { ip }));
    await expectRateLimited429(blockedThreads, DB_READ_IP_RATE_LIMIT);
    expect(blockedThreads.headers.get('set-cookie')).toBeNull();

    const blockedDetail = await getThread(
      makeRequest('/api/threads/missing', { ip }),
      routeParams('missing'),
    );
    await expectRateLimited429(blockedDetail, DB_READ_IP_RATE_LIMIT);

    const blockedArtifacts = await listArtifacts(makeRequest('/api/artifacts', { ip }));
    await expectRateLimited429(blockedArtifacts, DB_READ_IP_RATE_LIMIT);
  });

  it('still throttles requests that omit both IP headers and owner cookies', async () => {
    for (let i = 0; i < DB_WRITE_IP_RATE_LIMIT; i += 1) {
      const res = await createThread(
        makeRequest('/api/threads', { method: 'POST', body: { title: `No-header write ${i}` } }),
      );
      expect(res.status).toBe(201);
    }

    const blocked = await createThread(
      makeRequest('/api/threads', { method: 'POST', body: { title: 'Should be throttled' } }),
    );
    await expectRateLimited429(blocked, DB_WRITE_IP_RATE_LIMIT);
    expect(blocked.headers.get('set-cookie')).toBeNull();
  });
});

describe('differentiated read vs. write quotas', () => {
  it('enforces a strictly tighter limit on writes than on reads and keeps buckets isolated', async () => {
    expect(DB_WRITE_IP_RATE_LIMIT).toBeLessThan(DB_READ_IP_RATE_LIMIT);
    expect(DB_WRITE_OWNER_RATE_LIMIT).toBeLessThan(DB_READ_OWNER_RATE_LIMIT);

    const ip = '203.0.113.20';

    // Seed one thread and reuse its cookie.
    const first = await createThread(
      makeRequest('/api/threads', { method: 'POST', ip, body: { title: 'Seeded thread' } }),
    );
    expect(first.status).toBe(201);
    const cookie = extractCookiePair(first);
    const threadId = ((await first.json()) as { thread: { id: string } }).thread.id;

    // Exhaust the remaining write quota (mixing POST/PATCH/POST artifact).
    const writeQuota = Math.min(DB_WRITE_IP_RATE_LIMIT, DB_WRITE_OWNER_RATE_LIMIT);
    for (let i = 1; i < writeQuota; i += 1) {
      const res =
        i % 2 === 0
          ? await patchThread(
              makeRequest(`/api/threads/${threadId}`, {
                method: 'PATCH',
                ip,
                cookie,
                body: { title: `Update ${i}` },
              }),
              routeParams(threadId),
            )
          : await createArtifact(
              makeRequest('/api/artifacts', {
                method: 'POST',
                ip,
                cookie,
                body: { title: `artifact-${i}.ts`, code: `export const n = ${i};` },
              }),
            );
      expect(res.status).toBeLessThan(300);
    }

    // Write #31 is now rate-limited.
    const blockedWrite = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'Over write cap' },
      }),
    );
    await expectRateLimited429(blockedWrite, writeQuota);

    // Reads are STILL allowed well past the write quota because read limits are higher & separate.
    for (let i = 0; i < writeQuota + 10; i += 1) {
      const res = await listThreads(makeRequest('/api/threads', { ip, cookie }));
      expect(res.status).toBe(200);
    }
    const detailRead = await getThread(
      makeRequest(`/api/threads/${threadId}`, { ip, cookie }),
      routeParams(threadId),
    );
    expect(detailRead.status).toBe(200);
    const artifactRead = await listArtifacts(makeRequest('/api/artifacts', { ip, cookie }));
    expect(artifactRead.status).toBe(200);
  });
});

describe('secondary per-owner quota across IP rotation', () => {
  it('throttles a single owner rotating IPs on write operations without touching the handler', async () => {
    const initial = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip: '198.51.100.1',
        body: { title: 'Owner rotation seed' },
      }),
    );
    expect(initial.status).toBe(201);
    const cookie = extractCookiePair(initial);

    for (let i = 1; i < DB_WRITE_OWNER_RATE_LIMIT; i += 1) {
      const rotatedIp = `198.51.${Math.floor(i / 250) + 1}.${(i % 250) + 1}`;
      const res = await createArtifact(
        makeRequest('/api/artifacts', {
          method: 'POST',
          ip: rotatedIp,
          cookie,
          body: { title: `file-${i}.ts`, code: `export const v = ${i};` },
        }),
      );
      expect(res.status).toBe(201);
    }

    // Even from a brand-new IP, the same owner exceeds the per-owner write limit.
    const handlerSpy = vi.fn(async () => Response.json({ ok: true }));
    const blocked = await withRequestOwner(
      makeRequest('/api/threads', {
        method: 'POST',
        ip: '203.0.113.250',
        cookie,
        body: { title: 'Should be blocked by owner quota' },
      }),
      handlerSpy,
      { operation: 'write' },
    );
    await expectRateLimited429(blocked, DB_WRITE_OWNER_RATE_LIMIT);
    expect(handlerSpy).not.toHaveBeenCalled();

    // Another owner on a fresh IP is unaffected.
    const otherOwner = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip: '203.0.113.251',
        body: { title: 'Independent owner' },
      }),
    );
    expect(otherOwner.status).toBe(201);
  });

  it('throttles a single owner rotating IPs on read operations', async () => {
    const seed = await listThreads(makeRequest('/api/threads', { ip: '198.51.200.1' }));
    expect(seed.status).toBe(200);
    const cookie = extractCookiePair(seed);

    for (let i = 1; i < DB_READ_OWNER_RATE_LIMIT; i += 1) {
      const rotatedIp = `198.51.${Math.floor(i / 250) + 10}.${(i % 250) + 1}`;
      const res = await listArtifacts(makeRequest('/api/artifacts', { ip: rotatedIp, cookie }));
      expect(res.status).toBe(200);
    }

    const blockedRead = await listThreads(
      makeRequest('/api/threads', { ip: '203.0.113.252', cookie }),
    );
    await expectRateLimited429(blockedRead, DB_READ_OWNER_RATE_LIMIT);
  });
});

describe('normal requests within quota', () => {
  it('preserves full CRUD behavior, owner cookies, ETag, and rate-limit headers', async () => {
    const ip = '203.0.113.88';

    // First anonymous request receives a signed owner cookie and rate-limit headers.
    const created = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip,
        body: {
          title: 'Normal workflow thread',
          messages: [{ role: 'user', content: 'Hello world' }],
        },
      }),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    expect(created.headers.get('X-RateLimit-Limit')).toBe(String(DB_WRITE_OWNER_RATE_LIMIT));
    expect(created.headers.get('X-RateLimit-Remaining')).toBe(
      String(DB_WRITE_OWNER_RATE_LIMIT - 1),
    );
    const cookie = extractCookiePair(created);
    const createdBody = (await created.json()) as { thread: { id: string; title: string } };
    const threadId = createdBody.thread.id;

    // Returning authenticated/cookied owner can list, read detail (with ETag), patch, add artifact, and delete.
    const listed = await listThreads(makeRequest('/api/threads', { ip, cookie }));
    expect(listed.status).toBe(200);
    expect(listed.headers.get('set-cookie')).toBeNull();
    expect(listed.headers.get('X-RateLimit-Limit')).toBe(String(DB_READ_OWNER_RATE_LIMIT));
    expect(listed.headers.get('X-RateLimit-Remaining')).toBe(String(DB_READ_OWNER_RATE_LIMIT - 1));

    const detail = await getThread(
      makeRequest(`/api/threads/${threadId}`, { ip, cookie }),
      routeParams(threadId),
    );
    expect(detail.status).toBe(200);
    expect(detail.headers.get('ETag')).toBe('"1"');

    const patched = await patchThread(
      makeRequest(`/api/threads/${threadId}`, {
        method: 'PATCH',
        ip,
        cookie,
        body: { title: 'Updated workflow thread' },
      }),
      routeParams(threadId),
    );
    expect(patched.status).toBe(200);

    const artifact = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'helper.ts', code: 'export const x = 42;', threadId },
      }),
    );
    expect(artifact.status).toBe(201);

    const artifactList = await listArtifacts(makeRequest('/api/artifacts', { ip, cookie }));
    expect(artifactList.status).toBe(200);
    const artifactPayload = (await artifactList.json()) as { items: Array<{ title: string }> };
    expect(artifactPayload.items.map((item) => item.title)).toEqual(['helper.ts']);

    const deleted = await deleteThread(
      makeRequest(`/api/threads/${threadId}`, { method: 'DELETE', ip, cookie }),
      routeParams(threadId),
    );
    expect(deleted.status).toBe(200);
    expect(deleted.headers.get('Cache-Control')).toBe('no-store');
    expect((await deleted.json()) as { deleted: boolean }).toMatchObject({ deleted: true });
  });
});

describe('Cache-Control: no-store hardening', () => {
  it('enforces Cache-Control: no-store on all successful GET/POST/PATCH/DELETE thread and artifact responses', async () => {
    const ip = '203.0.113.101';

    const created = await createThread(
      makeRequest('/api/threads', { method: 'POST', ip, body: { title: 'No-store thread' } }),
    );
    expect(created.status).toBe(201);
    expect(created.headers.get('Cache-Control')).toBe('no-store');
    const cookie = extractCookiePair(created);
    const threadId = ((await created.json()) as { thread: { id: string } }).thread.id;

    const listedThreads = await listThreads(makeRequest('/api/threads', { ip, cookie }));
    expect(listedThreads.status).toBe(200);
    expect(listedThreads.headers.get('Cache-Control')).toBe('no-store');

    const threadDetail = await getThread(
      makeRequest(`/api/threads/${threadId}`, { ip, cookie }),
      routeParams(threadId),
    );
    expect(threadDetail.status).toBe(200);
    expect(threadDetail.headers.get('Cache-Control')).toBe('no-store');

    const patchedThread = await patchThread(
      makeRequest(`/api/threads/${threadId}`, {
        method: 'PATCH',
        ip,
        cookie,
        body: { title: 'No-store thread renamed' },
      }),
      routeParams(threadId),
    );
    expect(patchedThread.status).toBe(200);
    expect(patchedThread.headers.get('Cache-Control')).toBe('no-store');

    const createdArtifact = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'private.ts', code: 'export const secret = 1;', threadId },
      }),
    );
    expect(createdArtifact.status).toBe(201);
    expect(createdArtifact.headers.get('Cache-Control')).toBe('no-store');

    const listedArtifacts = await listArtifacts(makeRequest('/api/artifacts', { ip, cookie }));
    expect(listedArtifacts.status).toBe(200);
    expect(listedArtifacts.headers.get('Cache-Control')).toBe('no-store');

    const deletedThread = await deleteThread(
      makeRequest(`/api/threads/${threadId}`, { method: 'DELETE', ip, cookie }),
      routeParams(threadId),
    );
    expect(deletedThread.status).toBe(200);
    expect(deletedThread.headers.get('Cache-Control')).toBe('no-store');
  });

  it('overrides missing or cacheable Cache-Control headers inside withRequestOwner', async () => {
    const ip = '203.0.113.102';

    const noHeaderRes = await withRequestOwner(
      makeRequest('/api/threads', { ip }),
      async () => Response.json({ ok: true }),
      { operation: 'read' },
    );
    expect(noHeaderRes.status).toBe(200);
    expect(noHeaderRes.headers.get('Cache-Control')).toBe('no-store');

    const publicHeaderRes = await withRequestOwner(
      makeRequest('/api/threads', { ip }),
      async () =>
        Response.json(
          { ok: true },
          { headers: { 'Cache-Control': 'public, max-age=3600, s-maxage=86400' } },
        ),
      { operation: 'read' },
    );
    expect(publicHeaderRes.status).toBe(200);
    expect(publicHeaderRes.headers.get('Cache-Control')).toBe('no-store');

    const errorRes = await withRequestOwner(
      makeRequest('/api/threads', { ip }),
      async () => {
        throw new Error('boom');
      },
      { operation: 'read' },
    );
    expect(errorRes.status).toBe(500);
    expect(errorRes.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('per-owner record quotas', () => {
  it('enforces MAX_THREADS_PER_OWNER on POST /api/threads while allowing updates, deletes, and other owners', async () => {
    const ip = '203.0.113.120';
    const first = await createThread(
      makeRequest('/api/threads', { method: 'POST', ip, body: { title: 'Seed thread 0' } }),
    );
    expect(first.status).toBe(201);
    const cookie = extractCookiePair(first);
    const ownerId = ownerIdFromCookie(cookie);
    const firstThreadId = ((await first.json()) as { thread: { id: string } }).thread.id;

    // Seed remaining threads up to the exact per-owner thread ceiling.
    const database = getDatabase();
    const seededThreads = [];
    for (let i = 1; i < MAX_THREADS_PER_OWNER; i += 1) {
      seededThreads.push({
        id: `quota-thread-${i}`,
        ownerId,
        title: `Thread ${i}`,
        group: 'Today',
        modelId: 'kavora',
        version: 1,
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
        branchedFrom: null,
      });
    }
    const existing = database.exportRepositoryRecords();
    database.loadRepositoryRecords(
      {
        threads: [...existing.threads, ...seededThreads],
        messages: existing.messages,
        artifacts: existing.artifacts,
      },
      ownerId,
    );

    // Creating a new thread over quota is rejected with 409 QUOTA_EXCEEDED and no-store.
    const blockedCreate = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'Thread over quota' },
      }),
    );
    expect(blockedCreate.status).toBe(409);
    expect(blockedCreate.headers.get('Cache-Control')).toBe('no-store');
    expect((await blockedCreate.json()) as object).toMatchObject({
      error: {
        code: 'QUOTA_EXCEEDED',
        details: {
          resource: 'threads',
          limit: MAX_THREADS_PER_OWNER,
          current: MAX_THREADS_PER_OWNER,
        },
      },
    });

    // Branching a thread also creates a new thread and is rejected when at quota.
    const blockedBranch = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip,
        cookie,
        body: { branchFrom: { threadId: firstThreadId } },
      }),
    );
    expect(blockedBranch.status).toBe(409);
    expect(blockedBranch.headers.get('Cache-Control')).toBe('no-store');

    // Updating an existing thread ID still succeeds at the thread quota ceiling.
    const allowedPatch = await patchThread(
      makeRequest(`/api/threads/${firstThreadId}`, {
        method: 'PATCH',
        ip,
        cookie,
        body: { title: 'Updated existing thread at quota' },
      }),
      routeParams(firstThreadId),
    );
    expect(allowedPatch.status).toBe(200);
    expect(allowedPatch.headers.get('Cache-Control')).toBe('no-store');

    // Another owner has an independent quota and can still create threads.
    const otherOwnerCreate = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip: '203.0.113.121',
        body: { title: 'Other owner thread' },
      }),
    );
    expect(otherOwnerCreate.status).toBe(201);

    // Deleting an existing thread frees a slot so creation succeeds again.
    const deleted = await deleteThread(
      makeRequest(`/api/threads/${firstThreadId}`, { method: 'DELETE', ip, cookie }),
      routeParams(firstThreadId),
    );
    expect(deleted.status).toBe(200);

    const createdAfterDelete = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'Replacement thread within quota' },
      }),
    );
    expect(createdAfterDelete.status).toBe(201);
    expect(createdAfterDelete.headers.get('Cache-Control')).toBe('no-store');
  });

  it('enforces MAX_ARTIFACTS_PER_OWNER for new artifacts while allowing revisions to existing IDs', async () => {
    const ip = '203.0.113.130';
    const seedThread = await createThread(
      makeRequest('/api/threads', { method: 'POST', ip, body: { title: 'Artifact quota host' } }),
    );
    expect(seedThread.status).toBe(201);
    const cookie = extractCookiePair(seedThread);
    const ownerId = ownerIdFromCookie(cookie);
    const threadId = ((await seedThread.json()) as { thread: { id: string } }).thread.id;

    const firstArtifactRes = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'artifact-0.ts', code: 'export const v = 0;' },
      }),
    );
    expect(firstArtifactRes.status).toBe(201);
    const firstArtifactId = ((await firstArtifactRes.json()) as { artifact: { id: string } })
      .artifact.id;

    // Fill the owner's remaining distinct artifact slots up to MAX_ARTIFACTS_PER_OWNER.
    const database = getDatabase();
    const seededArtifacts = [];
    for (let i = 1; i < MAX_ARTIFACTS_PER_OWNER; i += 1) {
      seededArtifacts.push({
        id: `quota-artifact-${i}`,
        ownerId,
        lineageId: `quota-lineage-${i}`,
        previousArtifactId: null,
        threadId: null,
        messageId: null,
        title: `artifact-${i}.ts`,
        language: 'typescript',
        category: 'TypeScript',
        summary: '',
        code: `export const n = ${i};`,
        previousCode: null,
        revision: 1,
        version: 'v1',
        createdAt: '2026-11-28T00:00:00.000Z',
        updatedAt: '2026-11-28T00:00:00.000Z',
      });
    }
    const existing = database.exportRepositoryRecords();
    database.loadRepositoryRecords(
      {
        threads: existing.threads,
        messages: existing.messages,
        artifacts: [...existing.artifacts, ...seededArtifacts],
      },
      ownerId,
    );

    // Creating a brand-new artifact over quota is rejected with 409 QUOTA_EXCEEDED.
    const blockedArtifact = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip,
        cookie,
        body: { title: 'over-quota.ts', code: 'export const overflow = true;' },
      }),
    );
    expect(blockedArtifact.status).toBe(409);
    expect(blockedArtifact.headers.get('Cache-Control')).toBe('no-store');
    expect((await blockedArtifact.json()) as object).toMatchObject({
      error: {
        code: 'QUOTA_EXCEEDED',
        details: {
          resource: 'artifacts',
          limit: MAX_ARTIFACTS_PER_OWNER,
          current: MAX_ARTIFACTS_PER_OWNER,
        },
      },
    });

    // Inline artifacts embedded in POST /api/threads or PATCH /api/threads/[id] are also blocked.
    const blockedThreadWithArtifact = await createThread(
      makeRequest('/api/threads', {
        method: 'POST',
        ip,
        cookie,
        body: {
          title: 'Thread carrying inline artifact',
          messages: [
            {
              role: 'assistant',
              content: 'Here is code.',
              artifact: { title: 'inline.ts', code: 'export const x = 1;' },
            },
          ],
        },
      }),
    );
    expect(blockedThreadWithArtifact.status).toBe(409);
    expect(blockedThreadWithArtifact.headers.get('Cache-Control')).toBe('no-store');

    const blockedPatchWithArtifact = await patchThread(
      makeRequest(`/api/threads/${threadId}`, {
        method: 'PATCH',
        ip,
        cookie,
        body: {
          message: {
            role: 'assistant',
            content: 'Here is more code.',
            artifact: { title: 'inline-patch.ts', code: 'export const y = 2;' },
          },
        },
      }),
      routeParams(threadId),
    );
    expect(blockedPatchWithArtifact.status).toBe(409);
    expect(blockedPatchWithArtifact.headers.get('Cache-Control')).toBe('no-store');

    // Updating/revising an existing artifact ID is still permitted at the distinct-artifact ceiling.
    const revisedExisting = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip,
        cookie,
        body: { artifactId: firstArtifactId, code: 'export const v = 2;' },
      }),
    );
    expect(revisedExisting.status).toBe(200);
    expect(revisedExisting.headers.get('Cache-Control')).toBe('no-store');
    expect(
      ((await revisedExisting.json()) as { artifact: { revision: number } }).artifact.revision,
    ).toBe(2);

    // Another owner is unaffected and can still create new artifacts.
    const otherOwnerArtifact = await createArtifact(
      makeRequest('/api/artifacts', {
        method: 'POST',
        ip: '203.0.113.131',
        body: { title: 'independent.ts', code: 'export const ok = true;' },
      }),
    );
    expect(otherOwnerArtifact.status).toBe(201);

    // Total revision cap still bounds runaway revisions of existing artifacts.
    const overRevisionCap = checkOwnerArtifactQuota(database, ownerId, {
      newArtifacts: 0,
      newRevisions: 1,
      maxRevisions: MAX_ARTIFACTS_PER_OWNER + 1,
    });
    expect(overRevisionCap).toMatchObject({
      allowed: false,
      resource: 'artifact_revisions',
      limit: MAX_ARTIFACTS_PER_OWNER + 1,
      current: MAX_ARTIFACTS_PER_OWNER + 1,
    });
    expect(MAX_ARTIFACT_REVISIONS_PER_OWNER).toBeGreaterThan(MAX_ARTIFACTS_PER_OWNER);
  });
});
