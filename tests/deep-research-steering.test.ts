// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as researchPOST, resetResearchGuards } from '@/app/api/research/route';
import { POST as steerPOST, steerRateLimiter } from '@/app/api/research/[runId]/steer/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { resetDbRateLimiters } from '@/server/db/request-owner';
import {
  createMemorySteeringStore,
  setSteeringStoreForTests,
  STEERING_RUN_TTL_MS,
  STEERING_SIGNAL_CAP,
  type SteeringStore,
} from '@/server/research/steering-store';

vi.mock('node:dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const BASE = 'http://localhost:3000';
const OWNER_SECRET = 'deep-research-steering-test-secret';

function makeRequest(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    ip?: string;
    headers?: Record<string, string>;
    cookie?: string;
    signal?: AbortSignal;
  } = {},
): Request {
  const method = options.method ?? 'POST';
  const headers = new Headers(options.headers);
  headers.set('x-real-ip', options.ip ?? '203.0.113.66');
  if (options.cookie) headers.set('cookie', options.cookie);
  if (options.body !== undefined) headers.set('content-type', 'application/json');
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    signal: options.signal ?? null,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  });
}

function extractCookie(response: Response): string {
  const pair = response.headers.get('set-cookie')?.split(';')[0];
  if (!pair?.startsWith('kavora_owner=')) throw new Error('Expected signed kavora_owner cookie.');
  return pair;
}

function ownerIdFromCookie(cookie: string): string {
  const raw = cookie.slice('kavora_owner='.length);
  const ownerId = raw.split('.')[0];
  if (!ownerId) throw new Error('Expected owner id in cookie.');
  return ownerId;
}

function routeParams(runId: string): { params: Promise<{ runId: string }> } {
  return { params: Promise.resolve({ runId }) };
}

function parseSse(raw: string): Array<Record<string, unknown>> {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

let store: SteeringStore;

beforeEach(() => {
  store = createMemorySteeringStore();
  setSteeringStoreForTests(store);
  resetRateLimitStore();
  resetDbRateLimiters();
  steerRateLimiter.reset();
  resetResearchGuards();
  vi.stubEnv('KAVORA_OWNER_SECRET', OWNER_SECRET);
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('TAVILY_SEARCH_API_KEY', 'tvly-test-key-1234');
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
  vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'off');
});

afterEach(() => {
  setSteeringStoreForTests(null);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('steering store (in-memory semantics)', () => {
  it('creates, appends, drains and deletes run records', async () => {
    const record = await store.create({ runId: 'run-mem-0000000001', ownerId: 'owner-a', query: 'q' });
    expect(record.signals).toEqual([]);

    await store.push('run-mem-0000000001', { action: 'banDomain', domain: 'example.com' });
    await store.push('run-mem-0000000001', { action: 'stopEarly' });

    const drained = await store.take('run-mem-0000000001');
    expect(drained?.map((signal) => signal.action)).toEqual(['banDomain', 'stopEarly']);
    // take() drains: a second take sees nothing.
    expect(await store.take('run-mem-0000000001')).toEqual([]);

    await store.delete('run-mem-0000000001');
    expect(await store.get('run-mem-0000000001')).toBeNull();
  });

  it('caps queued signals per run', async () => {
    await store.create({ runId: 'run-mem-0000000002', ownerId: 'owner-a', query: 'q' });
    for (let index = 0; index < STEERING_SIGNAL_CAP + 10; index += 1) {
      await store.push('run-mem-0000000002', { action: 'addHint', hint: `hint number ${index} with enough length` });
    }
    const record = await store.get('run-mem-0000000002');
    expect(record?.signals.length).toBe(STEERING_SIGNAL_CAP);
  });

  it('expires records past the TTL', async () => {
    let clock = 1_000_000;
    const expiring = createMemorySteeringStore({ now: () => clock });
    await expiring.create({ runId: 'run-mem-0000000003', ownerId: 'owner-a', query: 'q' });
    clock += STEERING_RUN_TTL_MS + 1;
    expect(await expiring.get('run-mem-0000000003')).toBeNull();
    expect(await expiring.take('run-mem-0000000003')).toBeNull();
  });
});

describe('POST /api/research/[runId]/steer', () => {
  const RUN_ID = 'run-steer-000000001';

  async function ownerCookie(): Promise<{ cookie: string; ownerId: string }> {
    const res = await steerPOST(makeRequest(`/api/research/${RUN_ID}/steer`, { body: { action: 'stopEarly' } }), routeParams(RUN_ID));
    const cookie = extractCookie(res);
    return { cookie, ownerId: ownerIdFromCookie(cookie) };
  }

  it('rejects steering for a run owned by someone else with 404', async () => {
    await store.create({ runId: RUN_ID, ownerId: 'someone-else', query: 'q' });
    const res = await steerPOST(makeRequest(`/api/research/${RUN_ID}/steer`, { body: { action: 'stopEarly' } }), routeParams(RUN_ID));
    expect(res.status).toBe(404);
    expect(await store.get(RUN_ID)).toMatchObject({ signals: [] });
  });

  it('accepts a banDomain from the run owner and queues it', async () => {
    const { cookie, ownerId } = await ownerCookie();
    await store.create({ runId: RUN_ID, ownerId, query: 'q' });

    const res = await steerPOST(
      makeRequest(`/api/research/${RUN_ID}/steer`, { body: { action: 'banDomain', domain: 'Example.com/path' }, cookie }),
      routeParams(RUN_ID),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, action: 'banDomain', pending: 1 });

    const record = await store.get(RUN_ID);
    expect(record?.signals[0]).toMatchObject({ action: 'banDomain', domain: 'example.com' });
  });

  it('accepts addHint, skipBranch and stopEarly from the owner', async () => {
    const { cookie, ownerId } = await ownerCookie();
    await store.create({ runId: RUN_ID, ownerId, query: 'q' });

    const hint = await steerPOST(
      makeRequest(`/api/research/${RUN_ID}/steer`, { body: { action: 'addHint', hint: 'prefer primary government datasets' }, cookie }),
      routeParams(RUN_ID),
    );
    expect(hint.status).toBe(200);

    const skip = await steerPOST(
      makeRequest(`/api/research/${RUN_ID}/steer`, { body: { action: 'skipBranch', subQueryId: 'sq-evidence' }, cookie }),
      routeParams(RUN_ID),
    );
    expect(skip.status).toBe(200);

    const stop = await steerPOST(
      makeRequest(`/api/research/${RUN_ID}/steer`, { body: { action: 'stopEarly' }, cookie }),
      routeParams(RUN_ID),
    );
    expect(stop.status).toBe(200);

    const record = await store.get(RUN_ID);
    expect(record?.signals.map((signal) => signal.action)).toEqual(['addHint', 'skipBranch', 'stopEarly']);
  });

  it('rejects malformed actions with 400 and stores nothing', async () => {
    const { cookie, ownerId } = await ownerCookie();
    await store.create({ runId: RUN_ID, ownerId, query: 'q' });

    for (const body of [
      { action: 'deleteEverything' },
      { action: 'banDomain', domain: 'not a domain with spaces!' },
      { action: 'addHint', hint: 'hi' },
      { action: 'skipBranch', subQueryId: 'bad id with spaces' },
      { action: 'skipBranch', subQueryId: '' },
      'stopEarly',
    ]) {
      const res = await steerPOST(makeRequest(`/api/research/${RUN_ID}/steer`, { body, cookie }), routeParams(RUN_ID));
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await store.get(RUN_ID))?.signals).toEqual([]);
  });

  it('rejects oversized steering bodies before parsing', async () => {
    const { cookie, ownerId } = await ownerCookie();
    await store.create({ runId: RUN_ID, ownerId, query: 'q' });

    const res = await steerPOST(
      makeRequest(`/api/research/${RUN_ID}/steer`, {
        body: { action: 'stopEarly' },
        cookie,
        headers: { 'content-length': String(8_000) },
      }),
      routeParams(RUN_ID),
    );
    expect(res.status).toBe(413);
  });

  it('rejects invalid run id shapes with 400', async () => {
    const res = await steerPOST(
      makeRequest('/api/research/not%20a%20run/steer', { body: { action: 'stopEarly' } }),
      routeParams('not a run'),
    );
    expect(res.status).toBe(400);
  });
});

describe('POST /api/research (deep-research mode)', () => {
  const TAVILY = 'https://api.tavily.com/search';
  const query = 'container homes durability in coastal regions';

  const alphaText =
    'Alpha Systems field review of container homes in coastal regions. ' +
    'After nine years of oceanfront exposure, galvanized containers retained 94 percent structural integrity with sealed cut edges. ' +
    'Engineering anchors survived Category 2 wind events with no measurable displacement in weekly batch reviews.';
  const betaText =
    'Beta Lab retest challenges the container-home durability story. ' +
    'The 2026 chamber study measured significant section loss in salt-spray conditions after five simulated years. ' +
    'Reviewers cite corten steel below specification and poor edge sealing as the failure drivers in coastal projects.';

  function tavilyPayloadFor(question: string) {
    const isCritique = question.includes('criticism');
    const isUpdates = question.includes('latest developments');
    const results = isCritique
      ? [{ title: 'Beta Lab retest', url: 'https://beta-lab.org/retest', content: 'Contradicts the field review.', raw_content: betaText }]
      : isUpdates
        ? [{ title: 'Gamma updates', url: 'https://gamma-coast.example.com/updates', content: '2026 refurbishing programs.', raw_content: alphaText }]
        : [
            { title: 'Alpha Systems field review', url: 'https://alpha-source.com/field-review', content: 'Field data on coastal containers.', raw_content: alphaText },
            { title: 'Beta Lab retest', url: 'https://beta-lab.org/retest', content: 'Independent retest contradicts the field review.', raw_content: betaText },
          ];
    return new Response(JSON.stringify({ results }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }

  function routeFetch() {
    const calls: string[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      calls.push(url);
      if (url === TAVILY) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
        return tavilyPayloadFor(body.query ?? '');
      }
      if (url === 'https://api.openai.com/v1/chat/completions') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
        const content =
          (body.max_tokens ?? 0) <= 300
            ? JSON.stringify({
                subQueries: [
                  { id: 'sq-a', question: `${query}: key facts, data, and primary sources` },
                  { id: 'sq-b', question: `${query}: criticism, limitations, and open risks` },
                ],
              })
            : '## Executive Brief\nGrounded summary. [1]\n\n' +
              '## Sub-question Answers\n1. Answered. [1]\n\n' +
              '## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n\n' +
              '## Conflicts / Limitations\n- None.\n\n' +
              '<verified_claims>[]</verified_claims>';
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (url.startsWith('https://alpha-source.com/') || url.startsWith('https://beta-lab.org/') || url.startsWith('https://gamma-coast.example.com/')) {
        return new Response(
          `<!doctype html><html><head><title>source</title></head><body><main><p>${url.includes('beta-lab') ? betaText : alphaText}</p></main></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      }
      throw new Error(`Unexpected outbound request: ${url}`);
    });
    return { fetchMock, calls };
  }

  it('streams plan/hop/delta/verified_claims/complete events and cleans up the steering run', async () => {
    const { fetchMock } = routeFetch();
    vi.stubGlobal('fetch', fetchMock);

    const response = await researchPOST(
      makeRequest('/api/research', {
        // A BYOK Tavily key keeps this test's search evidence real: a run with no
        // readable sources must fail honestly instead of writing a brief.
        body: { mode: 'deep-research', query, tavilyApiKey: 'tvly-test-key-1234' },
        ip: '203.0.113.67',
        headers: {
          'x-kavora-provider': 'openai',
          'x-kavora-model': 'gpt-4.1-mini',
          'x-kavora-api-key': 'sk-test-key-1234',
        },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const runId = response.headers.get('x-kavora-run-id');
    expect(runId).toBeTruthy();

    // The steering record exists while the run's stream is open… and is gone after.
    const raw = await response.text();
    const events = parseSse(raw);
    const types = events.map((event) => event.type);
    expect(types[0]).toBe('plan');
    expect(types).toContain('hop_start');
    expect(types).toContain('verified_claims');
    expect(types.at(-1)).toBe('complete');
    expect(await store.get(String(runId))).toBeNull();

    // Steering the completed run must 404: the run is gone.
    const steer = await steerPOST(
      makeRequest(`/api/research/${runId}/steer`, { body: { action: 'stopEarly' } }),
      routeParams(String(runId)),
    );
    expect(steer.status).toBe(404);
  }, 15_000);

  it('returns 400 for queries that are too short instead of streaming', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const response = await researchPOST(
      makeRequest('/api/research', { body: { mode: 'deep-research', query: 'short' } }),
    );
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('aborts the run and deletes the steering record when the client disconnects', async () => {
    const controller = new AbortController();
    // Tavily never answers until the client disconnects.
    const hangingFetch = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
          if (signal?.aborted) return onAbort();
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
    );
    vi.stubGlobal('fetch', hangingFetch);

    const response = await researchPOST(
      makeRequest('/api/research', {
        body: { mode: 'deep-research', query },
        signal: controller.signal,
        ip: '203.0.113.68',
        headers: { 'x-tavily-api-key': 'tvly-test-key-1234' },
      }),
    );
    expect(response.status).toBe(200);
    const runId = String(response.headers.get('x-kavora-run-id'));
    expect(runId).toBeTruthy();

    controller.abort();
    const raw = await response.text();
    void raw; // stream terminates; content irrelevant

    // The steering record must be gone after the abort settles.
    const deadline = Date.now() + 5_000;
    let remaining = await store.get(runId);
    while (remaining && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      remaining = await store.get(runId);
    }
    expect(remaining).toBeNull();
  }, 15_000);
});
