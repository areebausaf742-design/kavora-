/**
 * `runtime.invoke` — the model-proposed tool-call path.
 *
 * A model may *propose* one call; `buildPlan` re-validates it against the
 * owner's real connections, discovered tools, argument schema, granted scopes
 * and approval policy before anything executes. These tests drive that surface.
 */
import { describe, expect, it } from 'vitest';
import { createPluginRuntime } from '@/server/plugins/runtime';
import type { PluginProviderAdapter } from '@/server/plugins/contracts';
import { FakeAdapter, OWNER_A, OWNER_B, connection, githubTools } from './fixtures';

const GRANTED = ['repo', 'repo:read', 'issues:write', 'code:read', 'issues:read'];

function runtimeWith(adapter: PluginProviderAdapter) {
  return createPluginRuntime({
    adapters: [adapter],
    listConnections: async ({ ownerId }) =>
      ownerId === OWNER_A
        ? [connection({ connectionId: 'conn-1', grantedScopes: GRANTED })]
        : ownerId === OWNER_B
          ? [connection({ connectionId: 'conn-b', ownerId: OWNER_B, grantedScopes: GRANTED })]
          : [],
    limits: { runTimeoutMs: 8_000, stepTimeoutMs: 3_000 },
  });
}

const owner = { ownerId: OWNER_A, requestId: 'req-invoke' };

describe('runtime.invoke (model-proposed tool call)', () => {
  it('runs a validated read-only call and returns verified findings plus the discovery snapshot', async () => {
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async (input) => ({
        ok: true,
        output: {
          data: { items: [{ title: 'Two open issues', detail: 'Issue 14 needs a maintainer.' }] },
          evidence: [
            {
              providerId: 'github',
              toolName: input.toolName,
              source: 'acme/widget issues',
              url: 'https://github.com/acme/widget/issues',
              snippet: 'Issue 14: investigate the stale failure.',
            },
          ],
        },
      }),
    });
    const runtime = runtimeWith(adapter);

    const { result, discovery } = await runtime.invoke({
      owner,
      userMessage: 'List the open issues in acme/widget',
      proposal: {
        providerId: 'github',
        connectionId: 'conn-1',
        toolName: 'issues.list',
        args: { owner: 'acme', repo: 'widget' },
      },
    });

    expect(result.state).toBe('completed');
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.promptBlock).toContain('<plugin_results>');
    expect(adapter.invocations).toEqual([
      expect.objectContaining({
        toolName: 'issues.list',
        args: { owner: 'acme', repo: 'widget' },
        ownerId: OWNER_A,
      }),
    ]);
    expect(discovery?.connectionCount).toBe(1);
    expect(discovery?.views[0]?.tools.map((tool) => tool.toolName)).toContain('issues.list');
  });

  it('rejects a tool that is not in the connection\'s discovered tools', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);

    const { result } = await runtime.invoke({
      owner,
      proposal: {
        providerId: 'github',
        connectionId: 'conn-1',
        toolName: 'secrets.dump',
        args: {},
      },
    });

    expect(result.state).toBe('failed');
    expect(result.plan.rejected.map((entry) => entry.code)).toContain('UNKNOWN_TOOL');
    expect(adapter.invocations).toHaveLength(0);
  });

  it('rejects a connection that does not belong to the verified owner', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);

    const { result } = await runtime.invoke({
      owner,
      proposal: {
        providerId: 'github',
        connectionId: 'conn-b',
        toolName: 'issues.list',
        args: { owner: 'acme', repo: 'widget' },
      },
    });

    expect(result.state).toBe('failed');
    expect(result.plan.rejected.map((entry) => entry.code)).toContain('CONNECTION_NOT_FOUND');
    expect(adapter.invocations).toHaveLength(0);
  });

  it('rejects arguments that do not satisfy the declared schema', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);

    const { result } = await runtime.invoke({
      owner,
      proposal: {
        providerId: 'github',
        connectionId: 'conn-1',
        toolName: 'issues.list',
        args: { owner: 'acme' },
      },
    });

    expect(result.state).toBe('failed');
    expect(result.plan.rejected.map((entry) => entry.code)).toContain('INVALID_TOOL_ARGUMENTS');
    expect(adapter.invocations).toHaveLength(0);
  });

  it('never executes a write tool: the chat path carries no approval grants', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);

    const { result } = await runtime.invoke({
      owner,
      proposal: {
        providerId: 'github',
        connectionId: 'conn-1',
        toolName: 'issues.create',
        args: { owner: 'acme', repo: 'widget', title: 'flaky test' },
      },
    });

    expect(result.state).toBe('awaiting-approval');
    expect(result.pendingApprovals).toHaveLength(1);
    expect(result.promptBlock).toBeUndefined();
    expect(adapter.invocations).toHaveLength(0);
  });

  it('fails closed for an invalid owner without touching any adapter', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);

    const { result } = await runtime.invoke({
      owner: { ownerId: '   ', requestId: 'req-invalid' },
      proposal: { providerId: 'github', connectionId: 'conn-1', toolName: 'issues.list', args: {} },
    });

    expect(result.state).toBe('failed');
    expect(result.errors[0]?.code).toBe('INVALID_REQUEST');
    expect(adapter.discoverCalls).toBe(0);
  });
});
