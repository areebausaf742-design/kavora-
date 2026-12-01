// @vitest-environment node
/**
 * Provider fallback + truncation plumbing for Deep Research synthesis.
 *
 * A lane that fails before emitting anything must not burn the run: the next
 * lane gets a turn. A lane that hits its output cap must report `truncated` so
 * the engine can label the brief partial instead of finished.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_LIVE_MODELS_ENDPOINT,
  resetBuiltInLiveModelCache,
} from '@/lib/ai/provider-client';
import {
  createDeepResearchCompleter,
  resolveSynthesisLanes,
  type SynthesisMeta,
} from '@/server/research/deep-research-completer';

const MESSAGES = [
  { role: 'system' as const, content: 'You write briefs.' },
  { role: 'user' as const, content: 'Research question: test.' },
];

/** Live-catalogue response for the built-in lane's server-side model discovery. */
const modelCatalogue = () =>
  Response.json({
    object: 'list',
    data: [
      {
        id: 'openai/gpt-5.4-nano',
        object: 'model',
        category: 'text',
        output_modalities: ['text'],
        supported_endpoints: ['/v1/chat/completions'],
        supported_parameters: ['stream'],
        paid_only: false,
      },
    ],
  });

beforeEach(() => {
  resetBuiltInLiveModelCache();
});

const OPENAI_SSE = (text: string, finish = 'stop'): string =>
  `data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: finish }] })}\n\n` +
  'data: [DONE]\n\n';

const BYOK_HEADERS = new Headers({
  'x-kavora-provider': 'openai',
  'x-kavora-model': 'gpt-4.1-mini',
  'x-kavora-api-key': 'sk-test-key-1234',
});

describe('createDeepResearchCompleter — provider fallback', () => {
  it('falls through to the next lane when the first provider fails before any content', async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith('https://api.groq.com')) {
        return new Response('upstream outage', { status: 503 });
      }
      return new Response(OPENAI_SSE('## Executive Brief\nBrief text. [1]'), {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    const headers = new Headers({
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
    });
    const completer = createDeepResearchCompleter(
      headers,
      {
        env: {
          // A configured deep-research lane is tried first and fails hard.
          KAVORA_DEEP_RESEARCH_PROVIDER: 'groq',
          KAVORA_DEEP_RESEARCH_MODEL: 'llama-3.3-70b-versatile',
          GROQ_API_KEY: 'gsk-test-key-1234',
        },
        fetchImpl: fetchImpl as unknown as typeof fetch,
        logger: () => undefined,
      },
    );
    expect(completer).not.toBeNull();
    const text = await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(text).toContain('Executive Brief');
    expect(calls.some((url) => url.startsWith('https://api.groq.com'))).toBe(true);
    expect(calls.some((url) => url.startsWith('https://api.openai.com'))).toBe(true);
  });

  it('reports the winning lane and cleanly completes when no truncation happened', async () => {
    const meta: SynthesisMeta[] = [];
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(OPENAI_SSE('## Executive Brief\nSupported text. [1]'), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const completer = createDeepResearchCompleter(
      BYOK_HEADERS,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
      (value) => meta.push(value),
    );
    const text = await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(text).toContain('Supported text');
    expect(meta).toHaveLength(1);
    expect(meta[0]?.truncated).toBe(false);
    expect(meta[0]?.lane).toContain('openai');
  });

  it('surfaces truncated=true when the provider stops at its output cap', async () => {
    const meta: SynthesisMeta[] = [];
    const fetchImpl = vi.fn<typeof fetch>(
      async () =>
        new Response(OPENAI_SSE('## Executive Brief\nCut off here', 'length'), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        }),
    );
    const completer = createDeepResearchCompleter(
      BYOK_HEADERS,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
      (value) => meta.push(value),
    );
    await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(meta[0]?.truncated).toBe(true);
  });

  it('does not interleave lanes once partial text has reached the user', async () => {
    const meta: SynthesisMeta[] = [];
    const deltas: string[] = [];
    let builtInCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.openai.com')) {
        // Deliver one real delta, then break the body. Pull-based so the first
        // frame is consumed before the failure, exactly like a provider dropping
        // the connection mid-brief.
        let pulls = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls === 1) {
              controller.enqueue(
                new TextEncoder().encode(
                  `data: ${JSON.stringify({ choices: [{ delta: { content: '## Executive Brief\\nHalf' } }] })}\n\n`,
                ),
              );
              return;
            }
            controller.error(new Error('socket hang up'));
          },
        });
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      builtInCalls += 1;
      return new Response(OPENAI_SSE('second lane brief'), { status: 200 });
    });
    // Lane 1 = the user's BYOK chat provider; lane 2 = the keyless built-in lane.
    const headers = new Headers({
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
      'x-kavora-default-live': 'true',
    });
    const completer = createDeepResearchCompleter(
      headers,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
      (value) => meta.push(value),
    );
    // Partial text already reached the client: retrying another lane would splice
    // two briefs together, so the failure must surface instead.
    await expect(
      completer!(MESSAGES, { maxTokens: 3_200, onDelta: (chunk) => deltas.push(chunk) }),
    ).rejects.toBeTruthy();
    expect(deltas.join('')).toContain('Half');
    expect(builtInCalls).toBe(0);
    expect(meta).toHaveLength(1);
    expect(meta[0]?.truncated).toBe(false);
  });

  it('falls back to the next lane when a provider times out before any content', async () => {
    let builtInCalls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.openai.com')) {
        // The watchdog aborts the request; the fetch rejects with a TimeoutError.
        throw new DOMException('Live stream went idle.', 'TimeoutError');
      }
      // Built-in lane model discovery on the current Pollinations API; only the
      // completions call counts as "the built-in lane ran".
      if (url === BUILT_IN_LIVE_MODELS_ENDPOINT) return modelCatalogue();
      builtInCalls += 1;
      return new Response(OPENAI_SSE('fallback brief'), { status: 200 });
    });
    const headers = new Headers({
      'x-kavora-provider': 'openai',
      'x-kavora-model': 'gpt-4.1-mini',
      'x-kavora-api-key': 'sk-test-key-1234',
      'x-kavora-default-live': 'true',
    });
    const completer = createDeepResearchCompleter(
      headers,
      { env: {}, fetchImpl: fetchImpl as unknown as typeof fetch, logger: () => undefined },
    );
    const text = await completer!(MESSAGES, { maxTokens: 3_200 });
    expect(text).toContain('fallback brief');
    expect(builtInCalls).toBe(1);
  });
});

describe('resolveSynthesisLanes', () => {
  it('never leaks a key into a lane label', () => {
    const lanes = resolveSynthesisLanes(BYOK_HEADERS, { env: {} });
    expect(lanes.length).toBeGreaterThan(0);
    for (const lane of lanes) {
      expect(lane.label).not.toContain('sk-test-key-1234');
    }
  });
});
