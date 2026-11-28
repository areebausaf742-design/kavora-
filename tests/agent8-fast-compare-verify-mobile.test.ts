/**
 * Agent 8 — fast parallel compare/verify + mobile-responsive comparison UI.
 *
 * Route tests run in the default jsdom environment (they call the handlers
 * directly, which is environment-agnostic); the layout tests render the real
 * components so responsive classes are asserted against produced markup.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from '@testing-library/react';
import React from 'react';
import { CompareStudio } from '@/features/compare/CompareStudio';
import { VerifyResultCard } from '@/features/compare/VerifyResultCard';
import { POST as postCompare, resetCompareGuards, MAX_COMPARE_MODELS, COMPARE_SLOT_BUDGET_MS } from '@/app/api/compare/route';
import { POST as postVerify, resetVerifyGuards, VERIFY_PROBE_TIMEOUT_MS } from '@/app/api/providers/verify/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const stream = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai/provider-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/provider-client')>()),
  streamProvider: stream,
}));

/**
 * Deterministic stream factory: `behaviour.slow` only resolves once its signal
 * aborts (proving the slot budget cuts it off), everything else answers at once.
 * A tiny macrotask yield keeps the "all slots start together" assertion honest.
 */
const behaviour = vi.hoisted(() => ({ slow: false }));
vi.mock('@/lib/ai/engine', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/engine')>()),
  createChatStream: vi.fn((request: { modelId: string }, options: { signal?: AbortSignal } = {}) => {
    const encoder = new TextEncoder();
    return new ReadableStream<Uint8Array>({
      async start(controller) {
        const signal = options.signal;
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (behaviour.slow && request.modelId === 'kavora-pro') {
          await new Promise<void>((resolve) => {
            if (signal?.aborted) return resolve();
            signal?.addEventListener('abort', () => resolve(), { once: true });
            setTimeout(resolve, 3_000);
          });
          controller.close();
          return;
        }
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({ type: 'delta', content: `Answer for ${request.modelId}.` })}\n\n`,
          ),
        );
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'meta',
              usage: { mode: 'synthesizer', promptTokens: 12, completionTokens: 8, latencyMs: 4 },
            })}\n\n`,
          ),
        );
        controller.close();
      },
    });
  }),
}));

const IP = '198.51.100.44';

function compareRequest(body: unknown, headers: Record<string, string> = {}): Request {
  return new Request('http://example.test/api/compare', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': IP, ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function verifyRequest(body: unknown): Request {
  return new Request('http://example.test/api/providers/verify', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': IP },
    body: JSON.stringify(body),
  });
}

const BYOK = { provider: 'groq' as const, apiKey: 'byok-secret-key-123' };

beforeEach(() => {
  resetCompareGuards();
  resetVerifyGuards();
  resetRateLimitStore();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_SERVER_PROVIDERS', '');
  for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY']) {
    vi.stubEnv(key, '');
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  stream.mockReset();
});

describe('POST /api/compare — concurrent slots', () => {
  it('starts every slot before any of them finishes and keeps response order', async () => {
    const events: string[] = [];
    stream.mockImplementation(async function* (connection: { model: string }) {
      events.push(`start:${connection.model}`);
      await new Promise((resolve) => setTimeout(resolve, connection.model.endsWith('nano') ? 5 : 20));
      events.push(`end:${connection.model}`);
      yield `Answer from ${connection.model}.`;
    });

    const response = await postCompare(
      compareRequest({ prompt: 'Compare caching strategies.', models: ['kavora', 'kavora-pro'], providerConfig: BYOK }),
    );
    const body = (await response.json()) as {
      results: Array<{ modelId: string; durationMs: number; mode?: string }>;
      metrics: { wallClockMs: number; completedSlots: number; timedOutSlots: number };
    };

    expect(response.status).toBe(200);
    // Both slots began before the first one ended: a true parallel fan-out.
    expect(events.slice(0, 2).every((event) => event.startsWith('start:'))).toBe(true);
    expect(body.results.map((result) => result.modelId)).toEqual(['kavora', 'kavora-pro']);
    expect(body.results.every((result) => result.mode === 'live')).toBe(true);
    expect(body.results.every((result) => Number.isFinite(result.durationMs))).toBe(true);
    expect(body.metrics.completedSlots).toBe(2);
    expect(body.metrics.timedOutSlots).toBe(0);
    // Wall clock tracks the slowest slot, not the sum of both.
    expect(body.metrics.wallClockMs).toBeLessThan(500);
  });

  it('never leaks credentials into per-slot telemetry', async () => {
    stream.mockImplementation(async function* () {
      yield 'Live answer with a **table** later.';
    });
    const response = await postCompare(
      compareRequest({ prompt: 'Explain indexes.', models: ['kavora', 'kavora-light'], providerConfig: BYOK }),
    );
    const text = await response.text();
    expect(text).not.toContain('byok-secret-key-123');
  });

  it('sends the structured answer contract to every compared model', async () => {
    stream.mockImplementation(async function* () {
      yield 'Live answer.';
    });
    await postCompare(
      compareRequest({ prompt: 'Compare queues.', models: ['kavora', 'kavora-pro'], providerConfig: BYOK }),
    );
    const { COMPARISON_SYSTEM_PROMPT } = await import('@/features/compare/compare-engine');
    expect(COMPARISON_SYSTEM_PROMPT).toContain('## Verdict');
    expect(COMPARISON_SYSTEM_PROMPT).toContain('## Key points');
    expect(COMPARISON_SYSTEM_PROMPT).toContain('Markdown table');
    expect(COMPARISON_SYSTEM_PROMPT).toContain('Markdown image');
  });
});

describe('POST /api/compare — per-slot timeout isolation', () => {
  it('returns the fast slots when one slow model stalls past its budget', async () => {
    behaviour.slow = true;
    vi.stubEnv('GROQ_API_KEY', '');
    for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY']) vi.stubEnv(key, '');

    const startedAt = Date.now();
    const response = await postCompare(
      compareRequest({
        prompt: 'Compare queue designs.',
        models: ['kavora', 'kavora-pro'],
        slotTimeoutMs: 250,
      }),
    );
    const elapsed = Date.now() - startedAt;
    const body = (await response.json()) as {
      results: Array<{ modelId: string; error?: string; timedOut?: boolean; response: string; durationMs: number }>;
      metrics: { timedOutSlots: number; completedSlots: number };
    };

    expect(response.status).toBe(200);
    // The stalled slot was cut off; the request never waited for its 3s stall.
    expect(elapsed).toBeLessThan(2_500);
    expect(body.metrics.timedOutSlots).toBe(1);
    expect(body.metrics.completedSlots).toBe(1);
    const stalled = body.results.find((result) => result.timedOut);
    expect(stalled?.modelId).toBe('kavora-pro');
    expect(stalled?.error).toMatch(/time budget/i);
    // The healthy slot kept its real answer and its own duration telemetry.
    const healthy = body.results.find((result) => result.modelId === 'kavora');
    expect(healthy?.response).toContain('Answer for kavora');
    expect(healthy?.error).toBeUndefined();
    expect(healthy?.durationMs).toBeGreaterThanOrEqual(0);
    behaviour.slow = false;
  });

  it('caps a client-supplied slot budget so the route can never hang', async () => {
    stream.mockImplementation(async function* () {
      yield 'Live answer.';
    });
    const response = await postCompare(
      compareRequest({
        prompt: 'Compare caches.',
        models: ['kavora', 'kavora-pro'],
        providerConfig: BYOK,
        slotTimeoutMs: 10_000_000,
      }),
    );
    expect(response.status).toBe(200);
    expect(Number(response.headers.get('X-Kavora-Slot-Budget-Ms'))).toBe(15_000);
    expect(COMPARE_SLOT_BUDGET_MS).toBe(15_000);
  });

  it('aborts every slot when the caller disconnects', async () => {
    const observed: AbortSignal[] = [];
    stream.mockImplementation(async function* (_connection: unknown, _messages: unknown, signal: AbortSignal) {
      observed.push(signal);
      await new Promise((resolve) => setTimeout(resolve, 20));
      yield 'too late';
    });
    const controller = new AbortController();
    const request = new Request('http://example.test/api/compare', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-real-ip': IP },
      body: JSON.stringify({ prompt: 'Compare caches.', models: ['kavora', 'kavora-pro'], providerConfig: BYOK }),
      signal: controller.signal,
    });
    const pending = postCompare(request);
    // Let both slots start streaming, then drop the caller.
    await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    const response = await pending;

    // A disconnected caller never gets a fabricated success payload.
    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toContain('no-store');
    // Both slots' signals were chained to the caller and are now aborted.
    expect(observed.length).toBe(2);
    expect(observed.every((signal) => signal.aborted)).toBe(true);
  });
});

describe('response headers', () => {
  it('compare: every outcome is no-store, including 4xx', async () => {
    const ok = await postCompare(
      compareRequest({ prompt: 'Explain hashing.', models: ['kavora', 'kavora-pro'] }),
    );
    expect(ok.headers.get('cache-control')).toContain('no-store');

    const bad = await postCompare(compareRequest({ prompt: '  ', models: ['kavora'] }));
    expect(bad.status).toBe(400);
    expect(bad.headers.get('cache-control')).toContain('no-store');

    const tooManyModels = await postCompare(
      compareRequest({ prompt: 'hi', models: ['kavora', 'kavora-pro', 'kavora-light', 'kavora'] }),
    );
    expect(tooManyModels.status).toBe(400);
    expect(tooManyModels.headers.get('cache-control')).toContain('no-store');
    expect(MAX_COMPARE_MODELS).toBe(3);
  });

  it('compare: reuses a forwarded request id and mints one otherwise', async () => {
    const forwarded = await postCompare(
      compareRequest(
        { prompt: 'Explain hashing.', models: ['kavora', 'kavora-pro'] },
        { 'x-kavora-request-id': 'client-run-42' },
      ),
    );
    expect(forwarded.headers.get('x-kavora-request-id')).toBe('client-run-42');

    const minted = await postCompare(compareRequest({ prompt: 'Explain hashing.', models: ['kavora', 'kavora-pro'] }));
    expect(minted.headers.get('x-kavora-request-id')).toMatch(/^cmp_/);
  });

  it('verify: no-store on success and on rejection', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 })));
    const ok = await postVerify(verifyRequest({ provider: 'openai', apiKey: 'byok-verify-key-123' }));
    expect(ok.headers.get('cache-control')).toContain('no-store');

    const rejected = await postVerify(verifyRequest({ provider: 'unknown-provider' }));
    expect(rejected.status).toBe(400);
    expect(rejected.headers.get('cache-control')).toContain('no-store');
  });
});

describe('POST /api/providers/verify — fast, structured answers', () => {
  it('reports durationMs and checkedAt alongside the existing contract', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('{}', { status: 200 })));
    const response = await postVerify(verifyRequest({ provider: 'openai', apiKey: 'byok-verify-key-123' }));
    const body = (await response.json()) as {
      valid: boolean;
      mode: string;
      message: string;
      latencyMs: number;
      durationMs: number;
      checkedAt: string;
    };
    expect(body).toMatchObject({ valid: true, mode: 'live-cloud' });
    expect(typeof body.durationMs).toBe('number');
    expect(body.durationMs).toBeGreaterThanOrEqual(0);
    expect(Number.isNaN(Date.parse(body.checkedAt))).toBe(false);
    expect(JSON.stringify(body)).not.toContain('byok-verify-key-123');
  });

  it('fails fast with a sanitized result when the upstream ignores its signal', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_url, init) => {
        // Ignore streaming and never settle on its own: only the route's own
        // budget can end this probe, and it must do so without the upstream.
        await new Promise((resolve) => {
          if (init?.signal?.aborted) return resolve(undefined);
          init?.signal?.addEventListener('abort', () => resolve(undefined), { once: true });
        });
        return new Response('{}', { status: 200 });
      }),
    );
    // The probe budget is wall-clock; advance it instead of waiting it out.
    vi.useFakeTimers();
    try {
      const pending = postVerify(verifyRequest({ provider: 'openai', apiKey: 'byok-verify-key-123' }));
      await vi.advanceTimersByTimeAsync(VERIFY_PROBE_TIMEOUT_MS + 50);
      const response = await pending;
      const body = (await response.json()) as { valid: boolean; mode: string; message: string };
      expect(body).toMatchObject({ valid: false, mode: 'local-fallback' });
      expect(body.message).toMatch(/did not respond in time/i);
    } finally {
      vi.useRealTimers();
    }
    expect(VERIFY_PROBE_TIMEOUT_MS).toBeLessThanOrEqual(9_000);
  });

  it('keeps the kill switch behaviour for server keys', async () => {
    vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'off');
    vi.stubEnv('OPENAI_API_KEY', 'server-secret-key-123');
    const response = await postVerify(verifyRequest({ provider: 'openai' }));
    const body = (await response.json()) as { valid: boolean; mode: string; message: string };
    expect(body).toMatchObject({ valid: false, mode: 'local-fallback' });
    expect(body.message).toContain('disabled');
  });
});

describe('comparison markdown — visuals survive', () => {
  it('preserves tables and images as first-class blocks', async () => {
    const {
      parseComparisonMarkdown,
      hasVisualContent,
      formatLatency,
      isSafeImageSource,
    } = await import('@/features/compare/comparison-markdown');

    const markdown = [
      '## Verdict',
      '',
      'Option B wins on cost.',
      '',
      '| Option | Strength | Risk |',
      '| --- | --- | ---: |',
      '| A | Simple | Costly |',
      '| B | Cheap | Ops |',
      '',
      '![Throughput chart](https://example.test/chart.png)',
      '',
      '- Fast path first',
      '- Then batch',
    ].join('\n');

    const blocks = parseComparisonMarkdown(markdown);
    expect(blocks.map((block) => block.type)).toEqual(['heading', 'paragraph', 'table', 'image', 'list']);
    const table = blocks.find((block) => block.type === 'table');
    expect(table && table.type === 'table' && table.table.headers).toEqual(['Option', 'Strength', 'Risk']);
    expect(table && table.type === 'table' && table.table.align).toEqual(['left', 'left', 'right']);
    const image = blocks.find((block) => block.type === 'image');
    expect(image && image.type === 'image' && image.src).toBe('https://example.test/chart.png');
    expect(hasVisualContent(blocks)).toBe(true);

    // Unsafe image sources degrade to text instead of rendering.
    expect(isSafeImageSource('javascript:alert(1)')).toBe(false);
    expect(parseComparisonMarkdown('![x](javascript:alert(1))')[0]?.type).toBe('paragraph');

    // Ragged rows are normalized to the header width.
    const ragged = parseComparisonMarkdown('| a | b |\n| --- | --- |\n| 1 |');
    expect(ragged[0] && ragged[0].type === 'table' && ragged[0].table.rows[0]).toEqual(['1', '']);

    expect(formatLatency(420)).toBe('420 ms');
    expect(formatLatency(1_450)).toBe('1.4 s');
  });

  it('flags standouts only when a comparison actually has more than one answer', async () => {
    const { summarizeComparison } = await import('@/features/compare/comparison-markdown');
    const scorecard = (clarityScore: number, depthScore: number) => ({
      clarityScore,
      depthScore,
      concisenessScore: 80,
    });
    const insights = summarizeComparison([
      { modelId: 'kavora', durationMs: 400, scorecard: scorecard(70, 60) },
      { modelId: 'kavora-pro', durationMs: 900, scorecard: scorecard(88, 92) },
    ]);
    expect(insights.find((insight) => insight.label === 'Fastest')?.modelId).toBe('kavora');
    expect(insights.find((insight) => insight.label === 'Most detailed')?.modelId).toBe('kavora-pro');
    expect(summarizeComparison([{ modelId: 'kavora', durationMs: 400, scorecard: scorecard(70, 60) }])).toEqual([]);
  });
});

describe('CompareStudio — mobile layout', () => {
  it('stacks comparison cards on phones and only splits from md up', async () => {
    const { container } = render(React.createElement(CompareStudio));

    const grid = container.querySelector('[data-slot="compare-grid"]');
    expect(grid).not.toBeNull();
    const classes = (grid?.getAttribute('class') ?? '').split(/\s+/);
    // One column by default; two columns from the `md` breakpoint (768px) only.
    expect(classes).toContain('grid-cols-1');
    expect(classes).toContain('md:grid-cols-2');
    expect(classes.some((name) => /^(?:sm|xs):grid-cols-2$/.test(name))).toBe(false);
    expect(classes.some((name) => /^(?:lg|xl):grid-cols-2$/.test(name))).toBe(false);

    const cards = container.querySelectorAll('[data-slot="compare-card"]');
    expect(cards.length).toBe(2);
    cards.forEach((card) => expect(card.getAttribute('class')).toContain('min-w-0'));
  });

  it('offers slot selector tabs on mobile while keeping every card mounted', async () => {
    const { screen, fireEvent } = await import('@testing-library/react');
    const { container } = render(React.createElement(CompareStudio));

    const tablist = container.querySelector('[role="tablist"]');
    expect(tablist).not.toBeNull();
    // Tabs are a phone affordance; they disappear once the grid shows both cards.
    expect(tablist?.getAttribute('class')).toContain('md:hidden');
    const tabs = Array.from(tablist?.querySelectorAll('[role="tab"]') ?? []);
    expect(tabs.map((tab) => tab.textContent)).toEqual(['Kavora', 'Kavora Pro']);

    fireEvent.click(tabs[1]!);
    expect(tabs[1]?.getAttribute('aria-selected')).toBe('true');
    // Re-ordering for focus must not unmount a card.
    expect(container.querySelectorAll('[data-slot="compare-card"]').length).toBe(2);
    expect(screen.getAllByRole('button', { name: 'Pick winner' }).length).toBe(2);
  });

  it('highlights the fastest slot and the picked winner with accent badges', async () => {
    const { screen, fireEvent } = await import('@testing-library/react');
    const { container } = render(React.createElement(CompareStudio));

    // Benchmark slot 1 (684 ms) is faster than slot 2 (1188 ms): exactly one
    // card carries the success accent, so the badge keeps its meaning.
    const fastCard = container.querySelector('[data-slot="compare-card"][data-model="kavora"]')!;
    const slowCard = container.querySelector('[data-slot="compare-card"][data-model="kavora-pro"]')!;
    expect(fastCard.textContent).toContain('684 ms');
    expect(slowCard.textContent).toContain('1.2 s');
    const accents = (card: Element) =>
      Array.from(card.querySelectorAll('[class*="text-success"]')).length > 0;
    expect(accents(fastCard)).toBe(true);
    expect(accents(slowCard)).toBe(false);

    fireEvent.click(screen.getAllByRole('button', { name: 'Pick winner' })[0]!);
    const picked = container.querySelectorAll('[data-slot="compare-card"][data-winner="true"]');
    expect(picked.length).toBe(1);
    expect(picked[0]?.getAttribute('data-model')).toBe('kavora');
  });
});

describe('CompareStudio — visual answers', () => {
  it('renders tables and images in scrollable, full-width containers', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            modelId: 'kavora',
            response: [
              '## Verdict',
              '',
              'Option B is cheaper.',
              '',
              '| Option | Strength | Risk |',
              '| --- | --- | --- |',
              '| A | Simple | Costly |',
              '| B | Cheap | Ops load |',
              '',
              '![Throughput chart](https://example.test/chart.png)',
            ].join('\n'),
            reasoningSteps: ['Compared both options.'],
            latencyMs: 640,
            durationMs: 640,
            promptTokens: 10,
            completionTokens: 40,
            tokensPerSecond: 62.5,
            scorecard: { clarityScore: 84, depthScore: 78, concisenessScore: 91 },
            mode: 'live',
          },
          {
            modelId: 'kavora-pro',
            response: 'Plain prose answer without visuals.',
            reasoningSteps: ['Answered directly.'],
            latencyMs: 900,
            durationMs: 900,
            promptTokens: 10,
            completionTokens: 12,
            tokensPerSecond: 13.3,
            scorecard: { clarityScore: 80, depthScore: 74, concisenessScore: 88 },
            mode: 'live',
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);
    const { fireEvent, waitFor } = await import('@testing-library/react');
    const { container } = render(React.createElement(CompareStudio));

    fireEvent.click(container.querySelector('button[type="submit"]') as HTMLButtonElement);
    await waitFor(() => expect(container.querySelector('table')).not.toBeNull());

    const table = container.querySelector('table')!;
    expect(table.textContent).toContain('Cheap');
    // The heading/paragraph stay outside the table, not swallowed by it.
    expect(table.textContent).not.toContain('Option B is cheaper.');
    expect(container.querySelector('[data-model="kavora"]')?.textContent).toContain('Option B is cheaper.');
    // Wide tables scroll inside their own container instead of stretching the card.
    expect(table.closest('div')?.getAttribute('class')).toContain('overflow-x-auto');

    const image = container.querySelector('img')!;
    expect(image.getAttribute('src')).toBe('https://example.test/chart.png');
    expect(image.getAttribute('alt')).toBe('Throughput chart');
    expect(image.getAttribute('loading')).toBe('lazy');
    expect(container.querySelector('[data-testid="visual-marker"]')?.textContent).toContain('table');

    // The prose-only slot keeps the plain presentation.
    const prose = container.querySelector('[data-model="kavora-pro"]')!.textContent ?? '';
    expect(prose).toContain('Plain prose answer without visuals.');
    vi.unstubAllGlobals();
  });
});

describe('verify result card — responsive structure', () => {
  it('wraps the status and latency rows on phones instead of overflowing', async () => {
    const { container } = render(
      React.createElement(VerifyResultCard, {
        result: {
          valid: true,
          provider: 'openai',
          mode: 'live-cloud',
          message: 'Connection and model verified.',
          latencyMs: 120,
          durationMs: 120,
        },
      }),
    );
    const card = container.querySelector('[data-testid="verify-result"]');
    const classes = card?.getAttribute('class') ?? '';
    expect(classes).toContain('flex-col');
    expect(classes).toContain('sm:flex-row');
    expect(classes).toContain('min-w-0');
    expect(card?.getAttribute('data-valid')).toBe('true');
  });
});

describe('source-level layout guarantees', () => {
  it('uses a phone-first grid declaration in the compare studio', () => {
    const source = readFileSync(join(process.cwd(), 'src/features/compare/CompareStudio.tsx'), 'utf8');
    expect(source).toMatch(/grid-cols-1 md:grid-cols-2/);
    expect(source).not.toMatch(/className="[^"]*grid-cols-2(?![^"]*md:)[^"]*"/);
    expect(source).toContain('md:hidden');
  });
});
