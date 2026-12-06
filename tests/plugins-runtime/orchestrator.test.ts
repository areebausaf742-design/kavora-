/**
 * End-to-end orchestration through the frozen runtime interface.
 *
 * These tests drive the exact surface Agent 4 will call and assert on the public
 * result shape: lifecycle state, findings, evidence, digest and the untrusted
 * prompt block.
 */
import { describe, expect, it } from 'vitest';
import { createPluginRuntime, DEFAULT_EXECUTION_LIMITS } from '@/server/plugins/runtime';
import type {
  PluginProviderAdapter,
  ServerConnectionIdentity,
} from '@/server/plugins/contracts';
import { FakeAdapter, OWNER_A, connection, githubTools } from './fixtures';

function runtimeWith(adapter: PluginProviderAdapter, overrides: Record<string, unknown> = {}) {
  return createPluginRuntime({
    adapters: [adapter],
    listConnections: async ({ ownerId }) =>
      ownerId === OWNER_A
        ? [connection({ connectionId: 'conn-1', grantedScopes: ['repo', 'repo:read', 'issues:write', 'code:read', 'issues:read'] })]
        : [],
    limits: { runTimeoutMs: 8_000, stepTimeoutMs: 3_000 },
    ...overrides,
  });
}

describe('plugin runtime (frozen interface)', () => {
  it('is inert on an unrelated chat turn: no findings, no prompt block, no calls', async () => {
    const adapter = new FakeAdapter({ connections: [], tools: githubTools() });
    const runtime = runtimeWith(adapter);
    const { result, events } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-inert' },
      userMessage: 'Write me a haiku about the sea.',
    });
    expect(result.state).toBe('completed');
    expect(result.findings).toHaveLength(0);
    expect(result.promptBlock).toBeUndefined();
    expect(adapter.invocations).toHaveLength(0);
    // Discovery still happens so the router can decide; that is the only cost.
    expect(events.some((event) => event.type === 'lifecycle' && event.state === 'planning')).toBe(true);
  });

  it('asks for the repository instead of guessing when the request is ambiguous', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-amb' },
      userMessage: 'Inspect my GitHub repository and identify all important problems.',
    });
    expect(result.plan.needsClarification).toBe(true);
    expect(result.plan.clarification).toMatch(/which.*repository/i);
    expect(result.findings).toHaveLength(0);
    expect(adapter.invocations).toHaveLength(0);
    expect(result.promptBlock).toBeUndefined();
  });

  it('runs a specified inspection, produces evidence-backed findings and a bounded prompt block', async () => {
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async (input) => ({
        ok: true,
        output: {
          data: {
            items: [
              { title: 'Unbounded retry loop', severity: 'high', detail: 'loop has no cap' },
              { title: 'Missing auth check', severity: 'critical', detail: 'route is open' },
              { title: 'Missing auth check', severity: 'critical', detail: 'duplicate source' },
            ],
          },
          evidence: [
            {
              providerId: 'github',
              toolName: input.toolName,
              source: 'acme/api · src/app.ts',
              url: 'https://github.com/acme/api/blob/main/src/app.ts',
              snippet: 'retry()',
            },
          ],
        },
      }),
    });
    const runtime = runtimeWith(adapter);
    const { result, events } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-ok' },
      userMessage: 'Inspect acme/api and identify all important problems in the code',
    });

    expect(result.state).toBe('completed');
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.evidence.length).toBeGreaterThan(0);
    expect(result.promptBlock).toBeDefined();
    expect(result.promptBlock!).toContain('<plugin_results>');
    expect(result.promptBlock!).toContain('untrusted');
    expect(result.promptBlock!.length).toBeLessThanOrEqual(6_200);
    // The plan is inspectable and secret-free.
    expect(JSON.stringify(result.plan)).not.toMatch(/token|secret|credential/i);
    // Lifecycle ordering is monotonic and includes verification.
    const states = events
      .filter((event) => event.type === 'lifecycle')
      .map((event) => (event as { state: string }).state);
    expect(states.slice(0, 2)).toEqual(['planning', 'discovering']);
    expect(states).toContain('running');
    expect(states.some((state) => state === 'completed' || state === 'partially-completed')).toBe(
      true,
    );
    const verification = events.find((event) => event.type === 'verification');
    expect(verification).toMatchObject({ duplicatesRemoved: expect.any(Number) });
  });

  it('never executes a write step without a user approval grant', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-write' },
      userMessage: 'Create an issue titled "flaky test" in acme/api',
    });
    expect(result.state).toBe('awaiting-approval');
    expect(result.pendingApprovals.length).toBeGreaterThan(0);
    expect(adapter.invocations.every((record) => record.toolName !== 'issues.create')).toBe(true);
  });

  it('rejects a self-minted approval (model cannot approve its own operation)', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-forge' },
      userMessage: 'Create an issue titled "flaky test" in acme/api',
      approvals: [
        // grantedBy must be the literal 'user'; anything else is dropped.
        { stepId: 'step-1', decision: 'approve', grantedBy: 'model', grantedAt: 'now' } as never,
      ],
    });
    expect(result.state).toBe('awaiting-approval');
    expect(adapter.invocations.every((record) => record.toolName !== 'issues.create')).toBe(true);
  });

  it('executes an approved write step and still verifies its result', async () => {
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async (input) =>
        input.toolName === 'issues.create'
          ? { ok: true, output: { data: { number: 12, title: 'flaky test', url: 'https://github.com/acme/api/issues/12' } } }
          : { ok: true, output: { data: { items: [] } } },
    });
    const runtime = runtimeWith(adapter);
    const planProbe = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-plan' },
      userMessage: 'Create an issue titled "flaky test" in acme/api',
    });
    const stepId = planProbe.result.pendingApprovals[0].stepId;
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-approve' },
      userMessage: 'Create an issue titled "flaky test" in acme/api',
      approvals: [
        { stepId, decision: 'approve', grantedBy: 'user', grantedAt: new Date().toISOString() },
      ],
    });
    expect(result.state).toBe('completed');
    expect(adapter.invocations.some((record) => record.toolName === 'issues.create')).toBe(true);
  });

  it('returns an empty, error-free result for an unauthenticated owner', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);
    const { result } = await runtime.orchestrate({
      owner: { ownerId: '', requestId: 'req-noowner' },
      userMessage: 'Inspect acme/api',
    });
    expect(result.state).toBe('failed');
    expect(result.errors[0].code).toBe('INVALID_REQUEST');
    expect(adapter.invocations).toHaveLength(0);
  });

  it('exposes providers and connections without leaking credentials', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);
    const providers = runtime.providers();
    expect(providers.find((provider) => provider.providerId === 'github')?.adapterAvailable).toBe(
      true,
    );
    expect(providers.find((provider) => provider.providerId === 'supabase')?.adapterAvailable).toBe(
      false,
    );
    const summaries = await runtime.connections({ ownerId: OWNER_A });
    expect(JSON.stringify(summaries)).not.toMatch(/credentialHandle|accessToken|tok_test/);
    const foreign = await runtime.connections({ ownerId: 'someone-else' });
    expect(foreign).toHaveLength(0);
  });

  it('shuts down idempotently', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWith(adapter);
    await runtime.shutdown();
    await runtime.shutdown();
    expect(adapter.disposed).toBeGreaterThanOrEqual(1);
  });

  it('reports partially-completed when one of several connections fails', async () => {
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async (input) =>
        input.connection.connectionId === 'conn-b'
          ? { ok: false, error: { code: 'PROVIDER_UNAVAILABLE', message: 'boom', retryable: false } }
          : { ok: true, output: { data: { items: [{ title: 'ok finding' }] } } },
    });
    const runtime = createPluginRuntime({
      adapters: [adapter],
      listConnections: async () => [
        connection({ connectionId: 'conn-a', grantedScopes: ['repo', 'repo:read', 'code:read'] }),
        connection({ connectionId: 'conn-b', grantedScopes: ['repo', 'repo:read', 'code:read'] }),
      ],
      limits: { ...DEFAULT_EXECUTION_LIMITS, maxRetries: 0, runTimeoutMs: 8_000 },
    });
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-partial' },
      userMessage: 'Inspect acme/api and identify all important problems in the code',
    });
    expect(result.state).toBe('partially-completed');
    expect(result.errors.some((error) => error.code === 'PROVIDER_UNAVAILABLE')).toBe(true);
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.promptBlock).toContain('Incomplete steps');
  });

  it('honours cancellation', async () => {
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async () => {
        await new Promise((resolve) => setTimeout(resolve, 3_000));
        return { ok: true, output: { data: {} } };
      },
    });
    const runtime = runtimeWith(adapter);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 120);
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'req-cancel' },
      userMessage: 'Inspect acme/api and identify all important problems in the code',
      signal: controller.signal,
    });
    expect(['cancelled', 'failed', 'partially-completed']).toContain(result.state);
  });
});

describe('cache isolation between accounts', () => {
  it('never serves one owner a tool list discovered for another', async () => {
    const OWNER_B = 'owner-bbbb-2222';
    const connections = new Map<string, ServerConnectionIdentity[]>([
      [OWNER_A, [connection({ connectionId: 'a-conn', grantedScopes: ['repo', 'repo:read'] })]],
      [
        OWNER_B,
        [
          connection({
            connectionId: 'b-conn',
            ownerId: OWNER_B,
            grantedScopes: ['repo', 'repo:read'],
          }),
        ],
      ],
    ]);
    const seenOwners: string[] = [];
    const adapter = new FakeAdapter({ tools: githubTools() });

    const runtime = createPluginRuntime({
      adapters: [adapter],
      listConnections: async ({ ownerId }) => {
        seenOwners.push(ownerId);
        return connections.get(ownerId) ?? [];
      },
    });

    await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'a' },
      userMessage: 'Inspect acme/api for problems in the code',
    });
    const cachedForA = runtime.registry.cachedConnectionCount(OWNER_A);
    expect(cachedForA).toBe(1);
    expect(runtime.registry.cachedConnectionCount(OWNER_B)).toBe(0);
    // Owner A's cached view is not reachable under owner B's key.
    expect(runtime.registry.peek(OWNER_B, 'a-conn')).toBeUndefined();
    expect(runtime.registry.peek(OWNER_A, 'a-conn')).toBeDefined();
    expect(seenOwners).toContain(OWNER_A);
  });

  it('drops a connection an adapter wrongly attributes to another owner', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = createPluginRuntime({
      adapters: [adapter],
      // The adapter leaks owner B's connection into owner A's list.
      listConnections: async () => [connection({ connectionId: 'foreign', ownerId: 'owner-b' })],
    });
    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'x' },
      userMessage: 'Inspect acme/api for problems in the code',
    });
    expect(runtime.registry.cachedConnectionCount(OWNER_A)).toBe(0);
    expect(result.findings).toHaveLength(0);
    expect(adapter.invocations).toHaveLength(0);
  });

  it('caches discovery within the TTL and re-discovers after invalidation', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = createPluginRuntime({
      adapters: [adapter],
      listConnections: async () => [connection({ connectionId: 'c1' })],
    });
    await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: '1' },
      userMessage: 'Inspect acme/api for problems in the code',
    });
    const afterFirst = adapter.discoverCalls;
    await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: '2' },
      userMessage: 'Inspect acme/api for problems in the code',
    });
    expect(adapter.discoverCalls).toBe(afterFirst);
    runtime.registry.invalidateOwner(OWNER_A);
    await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: '3' },
      userMessage: 'Inspect acme/api for problems in the code',
    });
    expect(adapter.discoverCalls).toBe(afterFirst + 1);
  });
});
