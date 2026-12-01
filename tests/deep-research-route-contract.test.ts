// @vitest-environment node
/**
 * Route-level contract for `/api/research` in deep-research mode.
 *
 * The bug this pins: users saw search activity but never received a research
 * report. The route must therefore always terminate in exactly one of
 * `complete` (a real brief) or `error` (honest failure with sources preserved),
 * and must keep the SSE stream alive with `progress` frames during long work.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as researchPOST, resetResearchGuards } from '@/app/api/research/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { resetDbRateLimiters } from '@/server/db/request-owner';
import { createMemorySteeringStore, setSteeringStoreForTests } from '@/server/research/steering-store';
import { RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE } from '@/types/deep-research';

vi.mock('node:dns/promises', () => ({
  default: { lookup: async () => [{ address: '93.184.216.34', family: 4 }] },
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));

const BASE = 'http://localhost:3000';
const OWNER_SECRET = 'deep-research-route-contract-test-secret';
const QUERY = 'container homes durability in coastal regions';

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

function makeRequest(body: unknown): Request {
  return new Request(`${BASE}/api/research`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-forwarded-for': '203.0.113.90',
      'x-kavora-owner-secret': OWNER_SECRET,
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
    },
    body: JSON.stringify(body),
  });
}

function parseSse(raw: string): Array<Record<string, unknown>> {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

let openAiMaxTokens: number[] = [];

function buildFetch(options: { tavilyEmpty?: boolean } = {}): typeof fetch {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'https://api.tavily.com/search') {
      const results = options.tavilyEmpty
        ? []
        : [
            {
              title: 'Alpha Systems field review',
              url: 'https://alpha-source.com/field-review',
              content: 'Field data on coastal containers.',
              raw_content: PAGE_TEXT,
            },
          ];
      return new Response(JSON.stringify({ results }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url === 'https://api.openai.com/v1/chat/completions') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { max_tokens?: number };
      openAiMaxTokens.push(body.max_tokens ?? 0);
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

beforeEach(() => {
  openAiMaxTokens = [];
  setSteeringStoreForTests(createMemorySteeringStore());
  resetRateLimitStore();
  resetDbRateLimiters();
  resetResearchGuards();
  vi.stubEnv('KAVORA_OWNER_SECRET', OWNER_SECRET);
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'off');
});

describe('POST /api/research — deep research terminal states', () => {
  it('streams progress frames and ends with a real brief marked complete', async () => {
    vi.stubGlobal('fetch', buildFetch());
    const response = await researchPOST(makeRequest({ mode: 'deep-research', query: QUERY, tavilyApiKey: 'tvly-test-key-1234' }));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const events = parseSse(await response.text());
    const types = events.map((event) => event.type);

    expect(types[0]).toBe('plan');
    // Progress proves the run is alive between search and the first delta.
    expect(types.filter((type) => type === 'progress').length).toBeGreaterThan(0);
    expect(types).toContain('source_read');
    expect(types).toContain('verified_claims');
    expect(types.at(-1)).toBe('complete');

    const deltas = events.filter((event) => event.type === 'delta');
    expect(deltas.length).toBeGreaterThan(0);
    const brief = deltas.map((event) => String(event.content)).join('');
    expect(brief).toContain('Executive Brief');
    expect(brief).not.toContain('<verified_claims>');

    const complete = events.find((event) => event.type === 'complete');
    expect(complete?.incomplete).toBeUndefined();
    // The synthesis call was given room for a full multi-section brief.
    expect(Math.max(...openAiMaxTokens)).toBeGreaterThanOrEqual(3_000);
  }, 20_000);

  it('ends with an honest error, not complete, when no source can be read', async () => {
    vi.stubGlobal('fetch', buildFetch({ tavilyEmpty: true }));
    const response = await researchPOST(makeRequest({ mode: 'deep-research', query: QUERY, tavilyApiKey: 'tvly-test-key-1234' }));
    const events = parseSse(await response.text());
    const types = events.map((event) => event.type);

    expect(types).not.toContain('complete');
    expect(types).not.toContain('verified_claims');
    const error = events.find((event) => event.type === 'error');
    expect(error?.code).toBe('no_usable_sources');
    // Every frame sent before the failure was a real stage marker.
    expect(types[0]).toBe('plan');
  }, 20_000);

  it('reports synthesis_model_unavailable when no provider lane is configured', async () => {
    vi.stubGlobal('fetch', buildFetch());
    const request = makeRequest({ mode: 'deep-research', query: QUERY, tavilyApiKey: 'tvly-test-key-1234' });
    // Remove every provider hint so the completer resolves no lane.
    request.headers.delete('x-kavora-provider');
    request.headers.delete('x-kavora-model');
    request.headers.delete('x-kavora-api-key');
    request.headers.set('x-kavora-default-live', 'false');

    const response = await researchPOST(request);
    const events = parseSse(await response.text());
    expect(events.map((event) => event.type)).not.toContain('complete');
    const error = events.find((event) => event.type === 'error');
    expect(error?.message).toBe(RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE);
    expect(error?.code).toBe('synthesis_model_unavailable');
  }, 20_000);
});
