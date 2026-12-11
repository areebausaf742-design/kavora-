/**
 * Raw chain-of-thought over /api/chat.
 *
 * When the model reasons inside `<thought>…</thought>` tags the route must
 * stream the block as `thought_delta` frames (with one `thought_end`), the
 * answer after the block as `text_delta`, and the raw tags nowhere. Turns that
 * never think keep the original `delta` frames untouched. The `<thought>`
 * protocol instruction reaches the upstream system prompt on every turn —
 * deep, fast, or a bare greeting — with no exceptions.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const { runChatPluginContext, runChatPluginToolCall } = vi.hoisted(() => ({
  runChatPluginContext: vi.fn(),
  runChatPluginToolCall: vi.fn(),
}));
vi.mock('@/server/plugins/chat', () => ({ runChatPluginContext, runChatPluginToolCall }));

import { POST } from '@/app/api/chat/route';
import { THOUGHT_PROTOCOL_PROMPT } from '@/lib/ai/thought-stream';

function chatRequest(
  body: unknown,
  clientKey: string,
  extras: Record<string, string> = {},
): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': clientKey,
      ...extras,
    },
    body: JSON.stringify(body),
  });
}

async function readEvents(response: Response): Promise<Array<Record<string, unknown>>> {
  const rawBody = await response.text();
  return rawBody
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

function mockUpstreamStream(text: string) {
  const upstream = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(
        `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`,
      ),
    );
  vi.stubGlobal('fetch', upstream);
  return upstream;
}

function upstreamBodies(upstream: ReturnType<typeof mockUpstreamStream>): string[] {
  return upstream.mock.calls.map((call) =>
    String((call[1] as RequestInit | undefined)?.body ?? ''),
  );
}

const COMPLEX_PROMPT =
  'Compare the trade-offs of sharding vs replication for a multi-tenant postgres architecture and recommend an approach.';
const SIMPLE_PROMPT = 'What color is the sky?';

beforeEach(() => {
  resetRateLimitStore();
  runChatPluginContext.mockReset();
  runChatPluginToolCall.mockReset();
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('POST /api/chat raw chain-of-thought', () => {
  it('streams thought_delta/thought_end/text_delta for a <thought> block and keeps the tags out', async () => {
    const upstream = mockUpstreamStream(
      '<thought>First check the edge cases.\nThen decide.</thought>The answer is 42.',
    );
    const events = await readEvents(
      await POST(
        chatRequest(
          {
            messages: [{ role: 'user', content: COMPLEX_PROMPT }],
            modelId: 'kavora',
            providerConfig: {
              provider: 'groq',
              apiKey: 'groq-test-key-0001',
              upstreamModel: 'openai/gpt-oss-120b',
            },
          },
          'cot-basic',
        ),
      ),
    );

    const thoughtEvents = events.filter((event) => event.type === 'thought_delta');
    expect(thoughtEvents.length).toBeGreaterThan(0);
    expect(thoughtEvents.map((event) => event.content).join('')).toBe(
      'First check the edge cases.\nThen decide.',
    );
    expect(events.filter((event) => event.type === 'thought_end')).toHaveLength(1);

    const answer = events
      .filter((event) => event.type === 'text_delta')
      .map((event) => event.content)
      .join('');
    expect(answer).toBe('The answer is 42.');

    // The raw tags never leak into any streamed content.
    for (const event of events) {
      if (typeof event.content === 'string') {
        expect(event.content).not.toContain('<thought>');
        expect(event.content).not.toContain('</thought>');
      }
    }
    expect(events.at(-1)?.type).toBe('done');
    expect(events.some((event) => event.type === 'meta')).toBe(true);

    // Every turn carries the <thought> protocol in the upstream system prompt.
    expect(upstreamBodies(upstream).join('\n')).toContain('<thought>');
    expect(upstreamBodies(upstream).join('\n')).toContain(
      'You must ALWAYS begin your response with a <thought> block',
    );
  });

  it('carries the <thought> protocol even for a simple turn, keeping plain delta frames when the model skips the block', async () => {
    const upstream = mockUpstreamStream('The sky is blue.');
    const events = await readEvents(
      await POST(
        chatRequest(
          {
            messages: [{ role: 'user', content: SIMPLE_PROMPT }],
            modelId: 'kavora',
            providerConfig: {
              provider: 'groq',
              apiKey: 'groq-test-key-0002',
              upstreamModel: 'openai/gpt-oss-120b',
            },
          },
          'cot-simple',
        ),
      ),
    );

    expect(events.some((event) => event.type === 'thought_delta')).toBe(false);
    expect(events.some((event) => event.type === 'text_delta')).toBe(false);
    expect(
      events
        .filter((event) => event.type === 'delta')
        .map((event) => event.content)
        .join(''),
    ).toContain('The sky is blue.');
    // The mandate reaches the model even for simple turns; a model that skips
    // the block is passed through byte-for-byte instead of being corrupted.
    expect(upstreamBodies(upstream).join('\n')).toContain(
      'You must ALWAYS begin your response with a <thought> block',
    );
    expect(upstreamBodies(upstream).join('\n')).toContain('<thought>');
  });

  it('classifies text before the block as delta and text after it as text_delta', async () => {
    mockUpstreamStream('Preamble.<thought>reasoning</thought>Final answer.');
    const events = await readEvents(
      await POST(
        chatRequest(
          {
            messages: [{ role: 'user', content: COMPLEX_PROMPT }],
            modelId: 'kavora',
            providerConfig: {
              provider: 'groq',
              apiKey: 'groq-test-key-0003',
              upstreamModel: 'openai/gpt-oss-120b',
            },
          },
          'cot-split',
        ),
      ),
    );
    expect(events).toMatchObject([
      { type: 'delta', content: 'Preamble.' },
      { type: 'thought_delta', content: 'reasoning' },
      { type: 'thought_end' },
      { type: 'text_delta', content: 'Final answer.' },
      { type: 'meta' },
      { type: 'done' },
    ]);
  });

  it('adds the <thought> protocol when plugin tools are sent to the model', async () => {
    runChatPluginContext.mockResolvedValue({
      authenticated: true,
      connectionCount: 1,
      usableConnectionCount: 1,
      discoveredToolCount: 1,
      promptBlock: '<plugin_results>none</plugin_results>',
      tools: [
        {
          name: 'plugin_github_issues_list',
          description: 'GitHub: List open issues in a repository',
          parameters: {
            type: 'object',
            properties: {
              owner: { type: 'object', description: 'Repository owner' },
              repo: { type: 'object', description: 'Repository name' },
            },
            required: ['owner', 'repo'],
            additionalProperties: false,
          },
          providerId: 'github',
          toolName: 'issues.list',
          connectionId: 'conn-secret-1',
        },
      ],
    });
    runChatPluginToolCall.mockResolvedValue({ ok: true, output: '[]' });

    const upstream = mockUpstreamStream('No issues found.');
    await readEvents(
      await POST(
        chatRequest(
          {
            messages: [{ role: 'user', content: SIMPLE_PROMPT }],
            modelId: 'kavora',
            providerConfig: {
              provider: 'groq',
              apiKey: 'groq-test-key-0004',
              upstreamModel: 'openai/gpt-oss-120b',
            },
          },
          'cot-tools',
          { authorization: 'Bearer verified-test-token' },
        ),
      ),
    );

    const body = upstreamBodies(upstream).join('\n');
    expect(body).toContain('<untrusted_plugin_context>');
    expect(body).toContain('<thought>');
    expect(body).toContain('You must ALWAYS begin your response with a <thought> block');
  });

  it('mandates a <thought> block for every response, no exceptions', () => {
    expect(THOUGHT_PROTOCOL_PROMPT).toContain(
      'You must ALWAYS begin your response with a <thought> block',
    );
    expect(THOUGHT_PROTOCOL_PROMPT).toContain('containing your reasoning');
    expect(THOUGHT_PROTOCOL_PROMPT).toContain('even for simple greetings');
    expect(THOUGHT_PROTOCOL_PROMPT).toContain('no exceptions');
    expect(THOUGHT_PROTOCOL_PROMPT).toContain('<thought>');
    expect(THOUGHT_PROTOCOL_PROMPT).toContain('</thought>');
    expect(THOUGHT_PROTOCOL_PROMPT).toContain('After the closing tag, provide your final answer.');
  });
});
