/**
 * Provider-side plugin tool calling.
 *
 * The model may only *propose* a call: this layer is responsible for sending the
 * read-only tool definitions in each provider's documented wire shape, for
 * reassembling streamed tool-call fragments, and for degrading to a tool-free
 * request when a lane rejects the `tools` field.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BUILT_IN_LIVE_ENDPOINT,
  BUILT_IN_LIVE_MODELS_ENDPOINT,
  resetBuiltInLiveModelCache,
  streamBuiltInFreeProvider,
  streamProvider,
  type Connection,
  type ProviderToolCall,
  type ProviderToolDefinition,
} from '@/lib/ai/provider-client';

const TOOL: ProviderToolDefinition = {
  name: 'plugin_github_issues_list',
  description: 'GitHub: List open issues in a repository',
  parameters: {
    type: 'object',
    properties: {
      owner: { type: 'string', description: 'Repository owner' },
      repo: { type: 'string', description: 'Repository name' },
      perPage: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
    },
    required: ['owner', 'repo'],
    additionalProperties: false,
  },
};

const MESSAGES = [
  { role: 'system' as const, content: 'You are Kavora.' },
  { role: 'user' as const, content: 'List issues in acme/widget' },
];

const sse = (frames: unknown[]) =>
  new Response(frames.map((frame) => `data: ${JSON.stringify(frame)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });

async function collect(stream: AsyncGenerator<string>): Promise<string> {
  let text = '';
  for await (const chunk of stream) text += chunk;
  return text;
}

function upstream(responses: Array<() => Response>) {
  const bodies: Record<string, unknown>[] = [];
  const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    const next = responses[Math.min(bodies.length - 1, responses.length - 1)]!;
    return next();
  });
  return { fetchMock, bodies };
}

beforeEach(() => {
  resetBuiltInLiveModelCache();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('streamProvider tool definitions', () => {
  it('sends OpenAI-shaped function tools and reassembles streamed tool-call fragments', async () => {
    const { fetchMock, bodies } = upstream([
      () =>
        sse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    { index: 0, id: 'call_1', type: 'function', function: { name: TOOL.name, arguments: '' } },
                  ],
                },
              },
            ],
          },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"owner":"acme",' } }] } }] },
          { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"repo":"widget"}' } }] } }] },
          { choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
        ]),
    ]);
    const calls: ProviderToolCall[][] = [];
    const connection: Connection = { provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-unit-test-key' };

    const text = await collect(
      streamProvider(connection, MESSAGES, undefined, {
        fetchImpl: fetchMock,
        tools: [TOOL],
        onToolCall: (received) => calls.push(received),
      }),
    );

    expect(bodies[0]?.tools).toEqual([
      { type: 'function', function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.parameters } },
    ]);
    expect(bodies[0]?.tool_choice).toBe('auto');
    expect(text).toBe('');
    expect(calls).toEqual([
      [{ id: 'call_1', name: TOOL.name, arguments: '{"owner":"acme","repo":"widget"}' }],
    ]);
  });

  it('sends Anthropic-shaped tools and reassembles input_json_delta fragments', async () => {
    const { fetchMock, bodies } = upstream([
      () =>
        sse([
          { type: 'message_start', message: { usage: { input_tokens: 12 } } },
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: 'toolu_1', name: TOOL.name, input: {} },
          },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"owner":"acme",' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '"repo":"widget"}' } },
          { type: 'content_block_stop', index: 0 },
          { type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 7 } },
        ]),
    ]);
    const calls: ProviderToolCall[][] = [];
    const connection: Connection = { provider: 'anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-ant-unit-key' };

    await collect(
      streamProvider(connection, MESSAGES, undefined, {
        fetchImpl: fetchMock,
        tools: [TOOL],
        onToolCall: (received) => calls.push(received),
      }),
    );

    expect(bodies[0]?.tools).toEqual([
      { name: TOOL.name, description: TOOL.description, input_schema: TOOL.parameters },
    ]);
    expect(calls).toEqual([
      [{ id: 'toolu_1', name: TOOL.name, arguments: '{"owner":"acme","repo":"widget"}' }],
    ]);
  });

  it('sends Gemini function declarations reduced to its Schema fields and reads functionCall parts', async () => {
    const { fetchMock, bodies } = upstream([
      () =>
        sse([
          {
            candidates: [
              {
                content: {
                  parts: [{ functionCall: { name: TOOL.name, args: { owner: 'acme', repo: 'widget' } } }],
                },
              },
            ],
          },
        ]),
    ]);
    const calls: ProviderToolCall[][] = [];
    const connection: Connection = { provider: 'gemini', model: 'gemini-3.8-flash', apiKey: 'AIza-unit-test-key' };

    await collect(
      streamProvider(connection, MESSAGES, undefined, {
        fetchImpl: fetchMock,
        tools: [TOOL],
        onToolCall: (received) => calls.push(received),
      }),
    );

    const declarations = (bodies[0]?.tools as Array<{ functionDeclarations: Array<Record<string, unknown>> }>)[0]
      ?.functionDeclarations;
    expect(declarations).toHaveLength(1);
    expect(declarations[0]?.name).toBe(TOOL.name);
    // Gemini's Schema proto has no `additionalProperties` and no `default`.
    expect(JSON.stringify(declarations[0]?.parameters)).not.toContain('additionalProperties');
    expect(JSON.stringify(declarations[0]?.parameters)).not.toContain('"default"');
    expect(JSON.stringify(declarations[0]?.parameters)).toContain('"required":["owner","repo"]');
    expect(calls).toEqual([
      [{ id: 'call_1', name: TOOL.name, arguments: '{"owner":"acme","repo":"widget"}' }],
    ]);
  });

  it('retries the same lane once without tools when the provider rejects the tools field', async () => {
    const { fetchMock, bodies } = upstream([
      () => new Response('tools are not supported', { status: 400 }),
      () => sse([{ choices: [{ delta: { content: 'Plain answer.' } }] }]),
    ]);
    const calls: ProviderToolCall[][] = [];
    const connection: Connection = { provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-unit-test-key' };

    const text = await collect(
      streamProvider(connection, MESSAGES, undefined, {
        fetchImpl: fetchMock,
        tools: [TOOL],
        onToolCall: (received) => calls.push(received),
      }),
    );

    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.tools).toBeDefined();
    expect(bodies[1]?.tools).toBeUndefined();
    expect(text).toBe('Plain answer.');
    expect(calls).toEqual([]);
  });

  it('never adds a tools field when the turn has no plugin tools', async () => {
    const { fetchMock, bodies } = upstream([() => sse([{ choices: [{ delta: { content: 'Hi.' } }] }])]);
    const connection: Connection = { provider: 'openai', model: 'gpt-4.1-mini', apiKey: 'sk-unit-test-key' };

    await collect(streamProvider(connection, MESSAGES, undefined, { fetchImpl: fetchMock }));

    expect(bodies[0]).not.toHaveProperty('tools');
    expect(bodies[0]).not.toHaveProperty('tool_choice');
  });
});

describe('built-in lane tool definitions', () => {
  const catalogue = (toolCalling: boolean) =>
    Response.json({
      object: 'list',
      data: [
        {
          id: 'catalog/ordinary-model',
          object: 'model',
          category: 'text',
          output_modalities: ['text'],
          supported_endpoints: ['/v1/chat/completions'],
          supported_parameters: toolCalling ? ['stream', 'tools', 'tool_choice'] : ['stream'],
          capabilities: toolCalling ? ['tool_calling'] : [],
          paid_only: false,
          community: false,
          health: { status: 'healthy' },
        },
      ],
    });

  function builtInFetch(toolCalling: boolean, completion: () => Response) {
    const bodies: Record<string, unknown>[] = [];
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input) === BUILT_IN_LIVE_MODELS_ENDPOINT) return catalogue(toolCalling);
      expect(String(input)).toBe(BUILT_IN_LIVE_ENDPOINT);
      bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
      return completion();
    });
    return { fetchMock, bodies };
  }

  it('sends tools only when the discovered catalogue model advertises tool calling', async () => {
    const { fetchMock, bodies } = builtInFetch(true, () =>
      sse([
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  { index: 0, id: 'call_1', type: 'function', function: { name: TOOL.name, arguments: '{"owner":"acme","repo":"widget"}' } },
                ],
              },
            },
          ],
        },
      ]),
    );
    const calls: ProviderToolCall[][] = [];

    const text = await collect(
      streamBuiltInFreeProvider(MESSAGES, 'You are Kavora.', undefined, {
        fetchImpl: fetchMock,
        tools: [TOOL],
        onToolCall: (received) => calls.push(received),
      }),
    );

    expect(bodies[0]?.tools).toEqual([
      { type: 'function', function: { name: TOOL.name, description: TOOL.description, parameters: TOOL.parameters } },
    ]);
    expect(text).toBe('');
    expect(calls).toEqual([
      [{ id: 'call_1', name: TOOL.name, arguments: '{"owner":"acme","repo":"widget"}' }],
    ]);
  });

  it('omits tools for a model whose catalogue entry does not advertise them', async () => {
    const { fetchMock, bodies } = builtInFetch(false, () =>
      sse([{ choices: [{ delta: { content: 'Plain answer.' } }] }]),
    );
    const calls: ProviderToolCall[][] = [];

    const text = await collect(
      streamBuiltInFreeProvider(MESSAGES, 'You are Kavora.', undefined, {
        fetchImpl: fetchMock,
        tools: [TOOL],
        onToolCall: (received) => calls.push(received),
      }),
    );

    expect(bodies[0]).not.toHaveProperty('tools');
    expect(text).toBe('Plain answer.');
    expect(calls).toEqual([]);
  });
});
