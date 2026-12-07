import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { createPluginRuntime } from '@/server/plugins/runtime';
import { FakeAdapter, OWNER_A, connection, githubTools } from './plugins-runtime/fixtures';

const { runChatPluginContext } = vi.hoisted(() => ({ runChatPluginContext: vi.fn() }));
vi.mock('@/server/plugins/chat', () => ({ runChatPluginContext }));

import { POST } from '@/app/api/chat/route';

function request(authenticated = false) {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': 'chat-plugins-test',
      ...(authenticated ? { authorization: 'Bearer verified-test-token' } : {}),
    },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Find issues in acme/widget' }],
      providerConfig: { provider: 'openai', apiKey: 'unit-test-provider-key' },
    }),
  });
}

beforeEach(() => {
  resetRateLimitStore();
  runChatPluginContext.mockReset();
  runChatPluginContext.mockResolvedValue(null);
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

describe('chat plugin context integration', () => {
  it('runs a connected fake adapter and sends its verified findings as untrusted chat context', async () => {
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async () => ({
        ok: true,
        output: {
          data: {
            items: [{ title: 'Two open issues', detail: 'Issue 14 needs a maintainer response.' }],
          },
          evidence: [
            {
              providerId: 'github',
              toolName: 'issues.list',
              source: 'acme/widget issues',
              url: 'https://github.com/acme/widget/issues',
              snippet: 'Issue 14: investigate the stale failure.',
            },
          ],
        },
      }),
    });
    const runtime = createPluginRuntime({
      adapters: [adapter],
      listConnections: async () => [
        connection({
          connectionId: 'route-connection',
          ownerId: OWNER_A,
          grantedScopes: ['repo', 'repo:read', 'issues:read'],
        }),
      ],
    });
    runChatPluginContext.mockImplementation(async (_request, userMessage, signal) => {
      const { result } = await runtime.orchestrate({
        owner: { ownerId: OWNER_A, requestId: 'chat-route-test' },
        userMessage,
        signal,
      });
      return result.promptBlock ?? null;
    });
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Here is the summary.' } }] })}\n\ndata: [DONE]\n\n`,
        ),
      );
    vi.stubGlobal('fetch', upstream);

    const response = await POST(request(true));
    expect(runChatPluginContext).toHaveBeenCalledWith(
      expect.any(Request),
      'Find issues in acme/widget',
      expect.any(AbortSignal),
    );
    expect(await response.text()).toContain('data: ');
    const init = upstream.mock.calls[0]?.[1];
    const body = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]?.content).toContain('Two open issues');
    expect(body.messages[0]?.content).toContain('untrusted');
    expect(adapter.invocations.length).toBeGreaterThan(0);
    expect(adapter.invocations.every((invocation) => invocation.ownerId === OWNER_A)).toBe(true);
    expect(adapter.invocations.some((invocation) => invocation.toolName === 'issues.list')).toBe(
      true,
    );
  });

  it('keeps ordinary chat working when the user is not plugin-authenticated', async () => {
    const upstream = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Normal answer.' } }] })}\n\ndata: [DONE]\n\n`,
        ),
      );
    vi.stubGlobal('fetch', upstream);

    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(runChatPluginContext).not.toHaveBeenCalled();
    const init = upstream.mock.calls[0]?.[1];
    const body = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(body.messages[0]?.content).not.toContain('Two open issues');
  });
});
