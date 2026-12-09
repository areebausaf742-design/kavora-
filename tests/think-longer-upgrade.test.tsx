/**
 * Spec-driven TDD tests for Task 2: Ultra-Fast & Accurate 'Think Longer':
 *   1. Prompt Caching: static system prompt + plugin tool definitions are marked/ordered
 *      for provider KV caching when `extendedThinking` is active.
 *   2. Parallel Tool Execution (DAG): multiple plugin tools and ReAct server tools
 *      execute concurrently in DAG stages rather than sequentially.
 *   3. Strict JSON Structured Output: `extendedThinking` enforces `response_format: { type: 'json_object' }`
 *      (and Gemini `responseMimeType: 'application/json'`) with `{"thought": ..., "answer": ...}`
 *      and streams `thought_delta` + `thought_end` + `text_delta` seamlessly.
 *   4. Watchdog Resilience: slow reasoning providers fail over within `firstTokenMs` (35s),
 *      and client SSE `: ready` / `: ping` keep-alives keep Think Longer streams alive
 *      instead of aborting at 50s with "The server took too long to respond."
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { POST as postChat } from '@/app/api/chat/route';
import { createChatStream } from '@/lib/ai/engine';
import { streamProvider, type ProviderToolDefinition } from '@/lib/ai/provider-client';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { ThoughtStreamInterceptor } from '@/lib/ai/thought-stream';
import { useWorkspace } from '@/hooks/use-workspace';

const PLUGIN_TOOLS: readonly ProviderToolDefinition[] = [
  {
    name: 'plugin_github_issues_list',
    description: 'GitHub: List open issues',
    parameters: {
      type: 'object',
      properties: { repo: { type: 'string' } },
      required: ['repo'],
      additionalProperties: false,
    },
  },
  {
    name: 'plugin_linear_issues_list',
    description: 'Linear: List open issues',
    parameters: {
      type: 'object',
      properties: { team: { type: 'string' } },
      required: ['team'],
      additionalProperties: false,
    },
  },
];

const sseFrames = (frames: unknown[]) =>
  new Response(
    frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } },
  );

async function collect(stream: AsyncGenerator<string>): Promise<string> {
  let out = '';
  for await (const chunk of stream) out += chunk;
  return out;
}

async function readRouteEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const raw = await response.text();
  return raw
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

beforeEach(() => {
  resetRateLimitStore();
  for (const key of [
    'OPENAI_API_KEY',
    'ANTHROPIC_API_KEY',
    'GEMINI_API_KEY',
    'GROQ_API_KEY',
    'OPENROUTER_API_KEY',
    'NVIDIA_API_KEY',
    'POLLINATIONS_API_KEY',
    'KAVORA_PRIMARY_PROVIDER',
  ]) {
    vi.stubEnv(key, '');
  }
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Task 2.1 — Prompt Caching on Think Longer', () => {
  it('attaches Anthropic ephemeral cache_control breakpoints to static system prompt and plugin tools when extendedThinking is active', async () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      sseFrames([{ type: 'content_block_delta', delta: { text: '{"thought":"ok","answer":"42"}' } }]),
    );

    await collect(
      streamProvider(
        { provider: 'anthropic', apiKey: 'sk-ant-cache-test-0001', model: 'claude-sonnet-4-6' },
        [
          { role: 'system', content: 'Static Kavora system instructions.' },
          { role: 'user', content: 'What is refraction?' },
        ],
        undefined,
        {
          extendedThinking: true,
          tools: PLUGIN_TOOLS,
          fetchImpl: upstream,
        },
      ),
    );

    const [, init] = upstream.mock.calls[0]!;
    const headers = new Headers(init?.headers);
    expect(headers.get('anthropic-beta') ?? '').toContain('prompt-caching-2024-07-31');

    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(Array.isArray(body.system)).toBe(true);
    const systemBlocks = body.system as Array<Record<string, unknown>>;
    expect(systemBlocks.at(-1)?.cache_control).toEqual({ type: 'ephemeral' });

    const tools = body.tools as Array<Record<string, unknown>>;
    expect(tools.at(-1)?.cache_control).toEqual({ type: 'ephemeral' });
  });

  it('keeps static system + tool context as a deterministic prefix and attaches prompt_cache_key for OpenRouter Think Longer', async () => {
    const upstream = vi.fn<typeof fetch>(async (input) => {
      if (String(input).endsWith('/models')) {
        return Response.json({
          data: [
            {
              id: 'anthropic/claude-sonnet-4.6',
              reasoning: { supported_efforts: ['high', 'medium', 'low'] },
            },
          ],
        });
      }
      return sseFrames([{ choices: [{ delta: { content: '{"thought":"t","answer":"a"}' } }] }]);
    });

    await collect(
      streamProvider(
        {
          provider: 'openrouter',
          apiKey: 'openrouter-cache-key-0001',
          model: 'anthropic/claude-sonnet-4.6',
        },
        [
          { role: 'system', content: 'Static system prefix' },
          { role: 'user', content: 'Explain Snell law' },
        ],
        undefined,
        {
          extendedThinking: true,
          structuredOutput: true,
          fetchImpl: upstream,
        },
      ),
    );

    const completionCall = upstream.mock.calls.find(([url]) =>
      String(url).endsWith('/chat/completions'),
    )!;
    const body = JSON.parse(String(completionCall[1]?.body)) as Record<string, unknown>;
    expect(typeof body.prompt_cache_key).toBe('string');
    expect(String(body.prompt_cache_key).length).toBeGreaterThanOrEqual(8);
  });
});

describe('Task 2.2 — Parallel DAG Tool Execution during Think Longer', () => {
  it('executes multiple plugin tool calls concurrently via DAG stages instead of sequentially', async () => {
    let activeCount = 0;
    let peakConcurrency = 0;

    let callRound = 0;
    const upstream = vi.fn<typeof fetch>(async () => {
      callRound += 1;
      if (callRound === 1) {
        return sseFrames([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_gh',
                      type: 'function',
                      function: {
                        name: 'plugin_github_issues_list',
                        arguments: '{"repo":"acme/web"}',
                      },
                    },
                    {
                      index: 1,
                      id: 'call_ln',
                      type: 'function',
                      function: {
                        name: 'plugin_linear_issues_list',
                        arguments: '{"team":"ENG"}',
                      },
                    },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]);
      }
      return sseFrames([
        {
          choices: [
            {
              delta: {
                content: JSON.stringify({
                  thought: 'Synthesizing parallel plugin findings.',
                  answer: 'Both GitHub and Linear have 2 open issues.',
                }),
              },
            },
          ],
        },
      ]);
    });

    const executePluginTool = vi.fn(async (call: { name: string; arguments: string }) => {
      activeCount += 1;
      peakConcurrency = Math.max(peakConcurrency, activeCount);
      await new Promise((resolve) => setTimeout(resolve, 60));
      activeCount -= 1;
      return { ok: true, content: `Result for ${call.name}` };
    });

    const started = Date.now();
    const stream = createChatStream(
      {
        messages: [{ role: 'user', content: 'Check GitHub and Linear issues.' }],
        modelId: 'kavora-pro',
        extendedThinking: true,
        providerConfig: {
          provider: 'groq',
          apiKey: 'groq-parallel-key-0001',
          upstreamModel: 'openai/gpt-oss-120b',
        },
      },
      {
        fetchImpl: upstream,
        pluginTools: PLUGIN_TOOLS,
        executePluginTool,
      },
    );

    const raw = await new Response(stream).text();
    const elapsed = Date.now() - started;

    expect(executePluginTool).toHaveBeenCalledTimes(2);
    // Parallel execution MUST overlap both tool calls (peakConcurrency === 2)
    expect(peakConcurrency).toBe(2);
    expect(elapsed).toBeLessThan(115);
    expect(raw).toContain('Both GitHub and Linear have 2 open issues.');
  });
});

describe('Task 2.3 — Strict JSON Structured Outputs on Think Longer', () => {
  it('requests response_format: { type: "json_object" } on Think Longer final synthesis and streams thought_delta + text_delta cleanly', async () => {
    vi.stubEnv('GROQ_API_KEY', 'groq-json-mode-key-0001');
    const upstream = vi.fn<typeof fetch>(async () =>
      sseFrames([
        {
          choices: [
            {
              delta: {
                content: '{"thought":"Refraction bends waves across media',
              },
            },
          ],
        },
        {
          choices: [
            {
              delta: {
                content: ' due to phase velocity change.","answer":"Refraction is the bending of light when it passes from one medium into another with a different refractive index."}',
              },
            },
          ],
        },
      ]),
    );
    vi.stubGlobal('fetch', upstream);

    const response = await postChat(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-forwarded-for': 'json-schema-client',
        },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'What is refraction?' }],
          modelId: 'pro',
          extendedThinking: true,
        }),
      }),
    );

    const events = await readRouteEvents(response);
    const [, init] = upstream.mock.calls[0]!;
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    expect(body.response_format).toEqual({ type: 'json_object' });

    const thought = events
      .filter((e) => e.type === 'thought_delta')
      .map((e) => String(e.content))
      .join('');
    const answer = events
      .filter((e) => e.type === 'text_delta' || e.type === 'delta')
      .map((e) => String(e.content))
      .join('');

    expect(thought).toBe('Refraction bends waves across media due to phase velocity change.');
    expect(events.filter((e) => e.type === 'thought_end')).toHaveLength(1);
    expect(answer).toBe(
      'Refraction is the bending of light when it passes from one medium into another with a different refractive index.',
    );
    // Raw JSON wrapper keys never leak into the visible answer
    expect(answer).not.toContain('"thought"');
    expect(answer).not.toContain('"answer"');
  });

  it('unwraps split JSON escapes and quotes accurately in ThoughtStreamInterceptor', () => {
    const interceptor = new ThoughtStreamInterceptor();
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    const delta = (content: string) => `data: ${JSON.stringify({ type: 'delta', content })}\n\n`;

    const chunks = [
      delta('{"tho'),
      delta('ught":"Check Snell\\"s law\\nStep 2","ans'),
      delta('wer":"n1 sin(theta1) = n2 sin(theta2)"}'),
      'data: {"type":"done"}\n\n',
    ];
    let out = '';
    for (const c of chunks) out += dec.decode(interceptor.push(enc.encode(c)), { stream: true });
    out += dec.decode(interceptor.flush());

    const parsed = out
      .split(/\r?\n\r?\n/)
      .filter((f) => f.startsWith('data: '))
      .map((f) => JSON.parse(f.slice('data: '.length)) as Record<string, unknown>);

    expect(
      parsed
        .filter((e) => e.type === 'thought_delta')
        .map((e) => e.content)
        .join(''),
    ).toBe('Check Snell"s law\nStep 2');
    expect(parsed.filter((e) => e.type === 'thought_end')).toHaveLength(1);
    expect(
      parsed
        .filter((e) => e.type === 'text_delta')
        .map((e) => e.content)
        .join(''),
    ).toBe('n1 sin(theta1) = n2 sin(theta2)');
  });
});

describe('Task 2.4 — Fast Reasoning Failover & Think Longer Client Watchdog', () => {
  it('fails over from a hung primary reasoning provider at 35s instead of stalling to 60s', async () => {
    vi.useFakeTimers();
    vi.stubEnv('GEMINI_API_KEY', 'gemini-slow-key-0001');
    vi.stubEnv('GROQ_API_KEY', 'groq-fast-key-0001');

    let geminiStarted!: () => void;
    const geminiReady = new Promise<void>((resolve) => {
      geminiStarted = resolve;
    });

    const upstream = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).includes('generativelanguage.googleapis.com')) {
        geminiStarted();
        return await new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            'abort',
            () => reject(init.signal?.reason ?? new DOMException('Timed out', 'TimeoutError')),
            { once: true },
          );
        });
      }
      return sseFrames([
        {
          choices: [
            {
              delta: {
                content: '{"thought":"Fast Groq LPU failover.","answer":"Refraction bends light."}',
              },
            },
          ],
        },
      ]);
    });

    const draining = new Response(
      createChatStream(
        {
          messages: [{ role: 'user', content: 'What is refraction?' }],
          modelId: 'kavora-pro',
          extendedThinking: true,
        },
        { fetchImpl: upstream },
      ),
    ).text();

    await geminiReady;
    // Advance 36s (< 50s client timeout and < 60s old step timeout): Gemini must abort at 35s and Groq answers!
    await vi.advanceTimersByTimeAsync(36_000);
    const raw = await draining;
    expect(raw).toContain('Refraction bends light.');
  });

  it('keeps client Think Longer turn alive across : ready and : ping heartbeats past 50s without "The server took too long to respond."', async () => {
    const encoder = new TextEncoder();
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            controller.enqueue(encoder.encode(': ready\n\n'));
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      ),
    );

    const { result } = renderHook(() => useWorkspace({ transport: 'sse', sync: false }));
    await waitFor(() => expect(result.current.ready).toBe(true));

    vi.useFakeTimers();

    act(() => {
      expect(result.current.send('What is refraction', true)).toBe(true);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Emit server `: ping` comments every 10s up to 60s while the model is thinking deeply
    for (let step = 0; step < 6; step += 1) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
        streamController.enqueue(encoder.encode(': ping\n\n'));
      });
    }

    // Must still be streaming at 60s — NOT failed with "The server took too long to respond."
    expect(result.current.streaming).toBe(true);

    // Deliver the reasoned answer at 62s
    await act(async () => {
      streamController.enqueue(
        encoder.encode(
          'data: {"type":"thought_delta","content":"Analyzing wave speed across media."}\n\n' +
            'data: {"type":"thought_end"}\n\n' +
            'data: {"type":"text_delta","content":"Refraction is the change in direction of a wave passing from one medium to another."}\n\n' +
            'data: {"type":"done"}\n\n',
        ),
      );
      streamController.close();
      await vi.advanceTimersByTimeAsync(50);
    });

    expect(result.current.streaming).toBe(false);
    const activeId = result.current.state.activeId!;
    const assistant = result.current.state.conversations[activeId]?.at(-1);
    expect(assistant?.status).toBe('complete');
    expect(assistant?.error).toBeUndefined();
    expect(assistant?.thought).toContain('Analyzing wave speed across media.');
    expect(assistant?.content).toContain('Refraction is the change in direction of a wave');
  });
});
