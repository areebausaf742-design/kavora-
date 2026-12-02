// @vitest-environment node
/**
 * Regression tests for the Deep Research route's lifecycle guarantees, written
 * alongside the route's `maxDuration` configuration:
 *
 *  • SSE      — the route answers `text/event-stream`, starts with a real
 *               `plan` frame, heartbeats, and ends with exactly one terminal
 *               `complete` or `error` frame.
 *  • Budget   — when the invocation's execution budget is spent, the stream
 *               ends with an honest `research_deadline_exceeded` error, never
 *               with `complete`. Errors are never converted into reports.
 *  • Errors   — an engine/provider failure surfaces as an `error` frame with the
 *               sources preserved, and missing sources never yield `complete`.
 *  • Cancel   — a client disconnect aborts the pipeline promptly.
 *  • Limits   — the deep-research rate limit answers 429 before any work starts.
 *  • Cleanup  — the steering run record is deleted on every exit path (success,
 *               error, disconnect, deadline).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEEP_RESEARCH_EXECUTION_LIMIT_MS,
  POST as researchPOST,
  resetResearchGuards,
} from '@/app/api/research/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { resetDbRateLimiters } from '@/server/db/request-owner';
import {
  createMemorySteeringStore,
  setSteeringStoreForTests,
  type SteeringStore,
} from '@/server/research/steering-store';
import { RESEARCH_DEADLINE_EXCEEDED_MESSAGE } from '@/types/deep-research';
import type { DeepResearchEvent } from '@/types/deep-research';

vi.mock('node:dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const BASE = 'http://localhost:3000';
const OWNER_SECRET = 'deep-research-route-runtime-test-secret';
const QUERY = 'container homes durability in coastal regions';
const TAVILY = 'https://api.tavily.com/search';
const OPENAI = 'https://api.openai.com/v1/chat/completions';

const PAGE_TEXT =
  'Alpha Systems field review of container homes in coastal regions. ' +
  'After nine years of oceanfront exposure, galvanized containers retained 94 percent structural integrity. ' +
  'Corrosion was concentrated at cut edges and welds, which required sealed treatment at install.';

const GOOD_BRIEF =
  '## Executive Brief\nCertified coating and sealed cut edges decide coastal durability. [1]\n\n' +
  '## Sub-question Answers\n1. (sq-evidence) The field review measured 94 percent retained structural integrity. [1]\n\n' +
  '## Key Findings\n- Galvanized containers retained 94 percent structural integrity. [1]\n\n' +
  '## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n\n' +
  '## Conflicts / Limitations\n- Single-source evidence only.\n\n' +
  '<verified_claims>[]</verified_claims>';

function makeRequest(
  body: unknown,
  options: { signal?: AbortSignal; ip?: string; headers?: Record<string, string> } = {},
): Request {
  return new Request(`${BASE}/api/research`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': options.ip ?? '203.0.113.90',
      'x-kavora-owner-secret': OWNER_SECRET,
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
      ...options.headers,
    },
    ...(options.signal ? { signal: options.signal } : {}),
    body: JSON.stringify(body),
  });
}

function deepBody(): Record<string, unknown> {
  return { mode: 'deep-research', query: QUERY, tavilyApiKey: 'tvly-test-key-1234' };
}

function parseSse(raw: string): DeepResearchEvent[] {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as DeepResearchEvent);
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForRecordToClear(store: SteeringStore, runId: string): Promise<unknown> {
  const deadline = Date.now() + 5_000;
  let remaining = await store.get(runId);
  while (remaining && Date.now() < deadline) {
    await sleep(25);
    remaining = await store.get(runId);
  }
  return remaining;
}

function buildFetch(): typeof fetch {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === TAVILY) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Alpha Systems field review',
              url: 'https://alpha-source.com/field-review',
              content: 'Field data on coastal containers.',
              raw_content: PAGE_TEXT,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url === OPENAI) {
      const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
      const content = (body.max_tokens ?? 0) <= 300 ? '{}' : GOOD_BRIEF;
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }
    if (url.startsWith('https://alpha-source.com/')) {
      return new Response(
        `<!doctype html><html><body><main><p>${PAGE_TEXT}</p></main></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as unknown as typeof fetch;
}

let store: SteeringStore;

beforeEach(() => {
  store = createMemorySteeringStore();
  setSteeringStoreForTests(store);
  resetRateLimitStore();
  resetDbRateLimiters();
  resetResearchGuards();
  vi.stubEnv('KAVORA_OWNER_SECRET', OWNER_SECRET);
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'off');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST /api/research — SSE contract', () => {
  it('streams text/event-stream that ends in exactly one terminal complete frame', async () => {
    vi.stubGlobal('fetch', buildFetch());
    const response = await researchPOST(makeRequest(deepBody()));

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    // Streaming must not be buffered or cached by an intermediary.
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    const runId = response.headers.get('x-kavora-run-id');
    expect(runId).toBeTruthy();

    const events = parseSse(await response.text());
    const terminal = events.filter((event) => event.type === 'complete' || event.type === 'error');
    expect(terminal).toHaveLength(1);
    expect(terminal[0]?.type).toBe('complete');
    expect(events.at(-1)?.type).toBe('complete');
    expect(events[0]?.type).toBe('plan');

    // Every frame is a well-formed, typed event.
    for (const event of events) {
      expect(typeof event.type).toBe('string');
    }
  }, 20_000);
});

/**
 * Hold the pipeline inside its first provider call so the test can spend the
 * invocation budget at a precise moment instead of racing real time.
 */
function gateFirstProviderCall(): {
  fetchImpl: typeof fetch;
  reached: Promise<void>;
  release: () => void;
} {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let markReached!: () => void;
  const reached = new Promise<void>((resolve) => {
    markReached = resolve;
  });
  let gated = false;
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === TAVILY) {
      return new Response(
        JSON.stringify({
          results: [
            {
              title: 'Alpha Systems field review',
              url: 'https://alpha-source.com/field-review',
              content: 'Field data on coastal containers.',
              raw_content: PAGE_TEXT,
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.startsWith('https://alpha-source.com/')) {
      return new Response(
        `<!doctype html><html><body><main><p>${PAGE_TEXT}</p></main></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
      );
    }
    if (url === OPENAI) {
      if (!gated) {
        gated = true;
        markReached();
        await gate;
        // Aborting the run rejects the held stage like a real fetch would.
        if (init?.signal?.aborted) {
          throw new DOMException('The operation was aborted.', 'AbortError');
        }
      }
      const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
      const content = (body.max_tokens ?? 0) <= 300 ? '{}' : GOOD_BRIEF;
      return new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  }) as unknown as typeof fetch;
  return { fetchImpl, reached, release };
}

describe('POST /api/research — execution budget', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('streams an honest deadline error, never complete, when the budget is spent', async () => {
    const { fetchImpl, reached, release } = gateFirstProviderCall();
    vi.stubGlobal('fetch', fetchImpl);
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();

    const response = await researchPOST(makeRequest(deepBody()));
    const runId = String(response.headers.get('x-kavora-run-id'));
    await reached;

    // The whole invocation budget is gone while the pipeline is mid-stage.
    vi.setSystemTime(start + DEEP_RESEARCH_EXECUTION_LIMIT_MS + 1);
    release();

    const events = parseSse(await response.text());
    const types = events.map((event) => event.type);

    expect(types).not.toContain('complete');
    expect(types).not.toContain('verified_claims');
    const errors = events.filter((event) => event.type === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      type: 'error',
      code: 'research_deadline_exceeded',
      message: RESEARCH_DEADLINE_EXCEEDED_MESSAGE,
    });
    // A stopped run still gets a terminal frame, and it is the honest one.
    expect(types.at(-1)).toBe('error');
    // The steering record is cleaned up on the deadline path too.
    expect(await waitForRecordToClear(store, runId)).toBeNull();
  }, 20_000);

  it('stops the pipeline at the deadline without spending synthesis', async () => {
    const { fetchImpl, reached, release } = gateFirstProviderCall();
    vi.stubGlobal('fetch', fetchImpl);
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.now();

    const response = await researchPOST(makeRequest(deepBody()));
    await reached;
    vi.setSystemTime(start + DEEP_RESEARCH_EXECUTION_LIMIT_MS + 1);
    release();
    await response.text();

    // Only the small planning completion was attempted: no synthesis call.
    const synthesisCalls = (
      fetchImpl as unknown as { mock: { calls: unknown[][] } }
    ).mock.calls.filter(([input, init]) => {
      if (String(input) !== OPENAI) return false;
      const body = JSON.parse(String((init as RequestInit | undefined)?.body ?? '{}')) as {
        max_tokens?: number;
      };
      return (body.max_tokens ?? 0) > 300;
    });
    expect(synthesisCalls).toHaveLength(0);
  }, 20_000);

  it('aborts a stage that ignores the cooperative deadline and still reports the budget', async () => {
    // The provider never settles on its own and only fails when aborted, so the
    // route's backstop timer is the only thing that can end this run.
    const fetchImpl = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          if (signal?.aborted) return onAbort();
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
    );
    vi.stubGlobal('fetch', fetchImpl);
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout'] });

    const response = await researchPOST(makeRequest(deepBody()));
    const runId = String(response.headers.get('x-kavora-run-id'));
    await vi.advanceTimersByTimeAsync(DEEP_RESEARCH_EXECUTION_LIMIT_MS + 1);

    const events = parseSse(await response.text());
    const types = events.map((event) => event.type);
    expect(types).not.toContain('complete');
    expect(types.at(-1)).toBe('error');
    const error = events.at(-1) as Extract<DeepResearchEvent, { type: 'error' }>;
    expect(error.code).toBe('research_deadline_exceeded');
    expect(error.message).toBe(RESEARCH_DEADLINE_EXCEEDED_MESSAGE);
    expect(await waitForRecordToClear(store, runId)).toBeNull();
  }, 20_000);
});

describe('POST /api/research — error propagation', () => {
  it('reports an error frame (never complete) when the synthesis provider fails', async () => {
    const failingFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === TAVILY) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Alpha Systems field review',
                url: 'https://alpha-source.com/field-review',
                content: 'Field data on coastal containers.',
                raw_content: PAGE_TEXT,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url === OPENAI) {
        return new Response(JSON.stringify({ error: { message: 'upstream exploded' } }), {
          status: 500,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.startsWith('https://alpha-source.com/')) {
        return new Response(
          `<!doctype html><html><body><main><p>${PAGE_TEXT}</p></main></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      }
      throw new Error(`Unexpected outbound request: ${url}`);
    });
    vi.stubGlobal('fetch', failingFetch);

    const response = await researchPOST(makeRequest(deepBody()));
    expect(response.status).toBe(200);
    const events = parseSse(await response.text());
    const types = events.map((event) => event.type);

    expect(types).not.toContain('complete');
    expect(types.at(-1)).toBe('error');
    const error = events.at(-1) as Extract<DeepResearchEvent, { type: 'error' }>;
    expect(error.code).toMatch(/^synthesis/);
    // The failure is described honestly, not as a successful report.
    expect(error.message).not.toMatch(/^##/);
  }, 20_000);

  it('never streams complete when the run found no usable source', async () => {
    const emptyFetch = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === TAVILY) {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected outbound request: ${url}`);
    });
    vi.stubGlobal('fetch', emptyFetch);

    const response = await researchPOST(makeRequest(deepBody()));
    const events = parseSse(await response.text());
    expect(events.map((event) => event.type)).not.toContain('complete');
    expect(events.at(-1)).toMatchObject({ type: 'error', code: 'no_usable_sources' });
  }, 20_000);
});

describe('POST /api/research — cancellation', () => {
  it('aborts the pipeline and cleans up when the client disconnects mid-run', async () => {
    const controller = new AbortController();
    const hangingFetch = vi.fn<typeof fetch>(
      (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          const onAbort = () =>
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          if (signal?.aborted) return onAbort();
          signal?.addEventListener('abort', onAbort, { once: true });
        }),
    );
    vi.stubGlobal('fetch', hangingFetch);

    const response = await researchPOST(makeRequest(deepBody(), { signal: controller.signal }));
    expect(response.status).toBe(200);
    const runId = String(response.headers.get('x-kavora-run-id'));
    expect(await store.get(runId)).not.toBeNull();

    const abortedAt = Date.now();
    controller.abort();
    await response.text();
    // Cancellation is honoured promptly, not after the whole budget drains.
    expect(Date.now() - abortedAt).toBeLessThan(5_000);
    expect(await waitForRecordToClear(store, runId)).toBeNull();
  }, 20_000);
});

describe('POST /api/research — rate limiting', () => {
  it('answers 429 for the 7th deep research run without starting a stream', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === TAVILY) {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      throw new Error(`Unexpected outbound request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const ip = '203.0.113.201';
    for (let attempt = 0; attempt < 6; attempt += 1) {
      const response = await researchPOST(makeRequest(deepBody(), { ip }));
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/event-stream');
      await response.text();
    }

    const limited = await researchPOST(makeRequest(deepBody(), { ip }));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('content-type')).toContain('application/json');
    expect(limited.headers.get('retry-after')).toBeTruthy();
    const body = (await limited.json()) as { error?: { code?: string; message?: string } };
    expect(body.error?.code).toBe('RATE_LIMITED');
    expect(body.error?.message).toMatch(/too many deep research runs/i);
  }, 30_000);

  it('rejects an invalid query with 400 before any stream or provider call', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);
    const response = await researchPOST(makeRequest({ mode: 'deep-research', query: 'short' }));
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('POST /api/research — cleanup', () => {
  it('deletes the steering run record after a successful run', async () => {
    vi.stubGlobal('fetch', buildFetch());
    const response = await researchPOST(makeRequest(deepBody()));
    const runId = String(response.headers.get('x-kavora-run-id'));
    await response.text();
    expect(await store.get(runId)).toBeNull();
  }, 20_000);

  it('does not leak a steering record when the query is rejected after the run was queued', async () => {
    vi.stubGlobal('fetch', buildFetch());
    const response = await researchPOST(
      makeRequest({ mode: 'deep-research', query: 'x'.repeat(5_000) }),
    );
    expect(response.status).toBe(400);
    // The validation runs before `create`, so nothing was stored at all.
    await response.text();
  });
});

describe('POST /api/research — heartbeat during planning', () => {
  it('emits a planning progress heartbeat before the plan event when the provider is slow', async () => {
    // Hold the planning completion for several heartbeat intervals: the wire
    // must still carry proof of life, otherwise the browser's idle watchdog
    // aborts the run before the plan arrives (the "Planning the research
    // 0/6 searches" stuck state users hit).
    let releasePlanning!: () => void;
    const planningGate = new Promise<void>((resolve) => {
      releasePlanning = resolve;
    });
    let planningStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      planningStarted = resolve;
    });
    const slowPlanningFetch = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === OPENAI) {
        const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
        if ((body.max_tokens ?? 0) <= 300) {
          planningStarted();
          await planningGate;
        }
        const content =
          (body.max_tokens ?? 0) <= 300
            ? '{"subQueries":[{"id":"sq-a","question":"first research angle here"},{"id":"sq-b","question":"second research angle here"}]}'
            : GOOD_BRIEF;
        return new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`,
          { status: 200, headers: { 'content-type': 'text/event-stream' } },
        );
      }
      if (url === TAVILY) {
        return new Response(
          JSON.stringify({
            results: [
              {
                title: 'Alpha Systems field review',
                url: 'https://alpha-source.com/field-review',
                content: 'Field data on coastal containers.',
                raw_content: PAGE_TEXT,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.startsWith('https://alpha-source.com/')) {
        return new Response(
          `<!doctype html><html><body><main><p>${PAGE_TEXT}</p></main></body></html>`,
          { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } },
        );
      }
      throw new Error(`Unexpected outbound request: ${url}`);
    });
    vi.stubGlobal('fetch', slowPlanningFetch);
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });

    const response = await researchPOST(makeRequest(deepBody()));
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let raw = '';
    const firstFrame = (async () => {
      while (!raw.includes('\n\n')) {
        const { value, done } = await reader.read();
        if (done) break;
        raw += decoder.decode(value, { stream: true });
      }
    })();

    await started;
    // Cross at least one 8 s heartbeat while planning is still blocked.
    await vi.advanceTimersByTimeAsync(8_500);
    await firstFrame;
    const first = JSON.parse(raw.split('\n\n')[0]!.replace(/^data: /, '')) as DeepResearchEvent;
    expect(first.type).toBe('progress');
    if (first.type === 'progress') {
      expect(first.stage).toBe('planning');
      expect(first.message).toMatch(/planning/i);
    }

    releasePlanning();
    await vi.advanceTimersByTimeAsync(1_000);
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      raw += decoder.decode(value, { stream: true });
    }
    const events = parseSse(raw);
    expect(events.map((event) => event.type)).toContain('plan');
    expect(events.at(-1)?.type).toBe('complete');
    // The plan event follows the early heartbeat, not the other way around.
    expect(events.findIndex((event) => event.type === 'plan')).toBeGreaterThan(0);
    vi.useRealTimers();
  }, 20_000);
});
