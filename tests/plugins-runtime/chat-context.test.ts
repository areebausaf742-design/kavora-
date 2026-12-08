/**
 * The chat ↔ plugin bridge.
 *
 * `runChatPluginContext` resolves one authenticated turn into an untrusted
 * prompt block plus the read-only tools the model may call, and
 * `runChatPluginToolCall` executes one model-requested call through the same
 * owner-verified runtime. Every diagnostic must stay credential-free.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginConnectionError } from '@/server/plugins/connections/errors';
import type {
  PluginAdapterTool,
  PluginToolRegistryView,
} from '@/server/plugins/contracts';
import { OWNER_A, githubTools } from './fixtures';

const mocks = vi.hoisted(() => ({
  isServerProvidersEnabled: vi.fn(),
  requireVerifiedPluginUser: vi.fn(),
  hasBearerAuthorization: vi.fn(),
  bootstrapPluginAdapters: vi.fn(),
  listAdapters: vi.fn(),
  createPluginRuntime: vi.fn(),
  orchestrate: vi.fn(),
  discover: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock('@/lib/ai/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/rate-limit')>()),
  isServerProvidersEnabled: mocks.isServerProvidersEnabled,
}));
vi.mock('@/server/plugins/connections/auth', () => ({
  requireVerifiedPluginUser: mocks.requireVerifiedPluginUser,
  hasBearerAuthorization: mocks.hasBearerAuthorization,
}));
vi.mock('@/server/plugins/adapters/bootstrap', () => ({
  bootstrapPluginAdapters: mocks.bootstrapPluginAdapters,
}));
vi.mock('@/server/plugins/registry/adapters', () => ({ listAdapters: mocks.listAdapters }));
// Only the runtime factory is faked: intent analysis and the model-tool
// projection stay real so the bridge is exercised as shipped.
vi.mock('@/server/plugins/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/plugins/runtime')>()),
  createPluginRuntime: mocks.createPluginRuntime,
}));

import { runChatPluginContext, runChatPluginToolCall } from '@/server/plugins/chat';

const ACCESS_TOKEN = 'never-log-this-access-token';

function authenticatedRequest() {
  return new Request('https://kavora.test/api/chat', {
    method: 'POST',
    headers: { authorization: `Bearer ${ACCESS_TOKEN}` },
  });
}

function view(tools: PluginAdapterTool[], connectionId = 'conn-1'): PluginToolRegistryView {
  return {
    provider: {
      providerId: 'github',
      displayName: 'GitHub',
      category: 'code',
      transport: 'direct-api',
      authKind: 'oauth',
      capabilities: ['repo.read', 'issues.read', 'code.search'],
      defaultScopes: ['offline_access'],
      adapterAvailable: true,
    },
    connectionId,
    tools,
    discoveredAt: 1_700_000_000_000,
    fromCache: false,
  };
}

function discovery(views: PluginToolRegistryView[], connectionCount = views.length) {
  return { connectionCount, views };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isServerProvidersEnabled.mockReturnValue(true);
  mocks.hasBearerAuthorization.mockImplementation((request: Request) =>
    (request.headers.get('authorization') ?? '').startsWith('Bearer '),
  );
  mocks.requireVerifiedPluginUser.mockResolvedValue({ id: OWNER_A, email: null });
  mocks.listAdapters.mockReturnValue([{ providerId: 'github' }]);
  mocks.createPluginRuntime.mockReturnValue({
    orchestrate: mocks.orchestrate,
    discover: mocks.discover,
    invoke: mocks.invoke,
  });
  mocks.orchestrate.mockResolvedValue({
    result: { promptBlock: '<plugin_results>safe finding</plugin_results>', errors: [] },
    discovery: discovery([view(githubTools())]),
  });
  mocks.discover.mockResolvedValue(discovery([view(githubTools())]));
  mocks.invoke.mockResolvedValue({
    result: {
      state: 'completed',
      promptBlock: '<plugin_results>tool output</plugin_results>',
      findings: [{ id: 'F1' }],
      evidence: [{ id: 'E1' }],
      errors: [],
      pendingApprovals: [],
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chat plugin context bridge', () => {
  it('bootstraps lazily once and binds orchestration to the verified user', async () => {
    const request = authenticatedRequest();
    const first = await runChatPluginContext(request, 'Inspect acme/widget');
    const second = await runChatPluginContext(request, 'Find issues in acme/widget');

    expect(first?.authenticated).toBe(true);
    expect(first?.promptBlock).toContain('safe finding');
    expect(second?.promptBlock).toContain('safe finding');
    expect(mocks.bootstrapPluginAdapters).toHaveBeenCalledOnce();
    expect(mocks.createPluginRuntime).toHaveBeenCalledOnce();
    expect(mocks.orchestrate).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { ownerId: OWNER_A, requestId: expect.any(String) },
        userMessage: 'Find issues in acme/widget',
      }),
    );
  });

  it('exposes only read-only discovered tools, with model-safe function names', async () => {
    const context = await runChatPluginContext(authenticatedRequest(), 'List issues in acme/widget');

    expect(context?.connectionCount).toBe(1);
    expect(context?.usableConnectionCount).toBe(1);
    expect(context?.discoveredToolCount).toBe(5);
    // `issues.create` is a write tool and must never reach the model.
    expect(context?.tools.map((tool) => tool.toolName).sort()).toEqual([
      'code.search',
      'issues.list',
      'pulls.list',
      'repos.get',
    ]);
    for (const tool of context?.tools ?? []) {
      expect(tool.name).toMatch(/^[A-Za-z0-9_-]{1,64}$/);
      expect(tool.name.startsWith('plugin_github_')).toBe(true);
      expect(tool.parameters.type).toBe('object');
    }
    expect(context?.tools.find((tool) => tool.toolName === 'issues.list')?.parameters.required).toEqual(
      ['owner', 'repo'],
    );
  });

  it('stays inert on a plugin-irrelevant turn: no tools are sent to the model', async () => {
    const context = await runChatPluginContext(authenticatedRequest(), 'Write me a haiku about the sea');

    expect(context?.authenticated).toBe(true);
    expect(context?.tools).toEqual([]);
    expect(context?.discoveredToolCount).toBe(5);
  });

  it('logs credential-free counts and never the token, owner id or connection id', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    await runChatPluginContext(authenticatedRequest(), 'List issues in acme/widget');

    expect(info).toHaveBeenCalledWith('[plugins] chat context', {
      authenticated: true,
      connections: 1,
      usableConnections: 1,
      discoveredTools: 5,
      tools: 4,
      promptBlock: true,
    });
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain(ACCESS_TOKEN);
    expect(logged).not.toContain(OWNER_A);
    expect(logged).not.toContain('conn-1');
  });

  it('logs only a safe error code and continues without context when authentication fails', async () => {
    mocks.requireVerifiedPluginUser.mockRejectedValue(
      new PluginConnectionError('UNAUTHENTICATED', ACCESS_TOKEN, { status: 401 }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(runChatPluginContext(authenticatedRequest(), 'hello')).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('[plugins] chat context unavailable', {
      authenticated: false,
      code: 'UNAUTHENTICATED',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ACCESS_TOKEN);
  });

  it('does not authenticate or bootstrap plugins when providers are disabled or the turn is a guest turn', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    mocks.isServerProvidersEnabled.mockReturnValue(false);
    await expect(runChatPluginContext(authenticatedRequest(), 'hello')).resolves.toBeNull();
    expect(info).toHaveBeenCalledWith('[plugins] chat context skipped', {
      authenticated: false,
      reason: 'providers-disabled',
    });

    mocks.isServerProvidersEnabled.mockReturnValue(true);
    const guestRequest = new Request('https://kavora.test/api/chat', { method: 'POST' });
    await expect(runChatPluginContext(guestRequest, 'hello')).resolves.toBeNull();
    expect(mocks.requireVerifiedPluginUser).not.toHaveBeenCalled();
    expect(mocks.bootstrapPluginAdapters).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('[plugins] chat context skipped', {
      authenticated: false,
      reason: 'no-bearer',
    });
  });
});

describe('chat plugin tool call', () => {
  it('resolves the function name server-side and executes it through the runtime', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const result = await runChatPluginToolCall(
      authenticatedRequest(),
      { name: 'plugin_github_issues_list', arguments: '{"owner":"acme","repo":"widget"}' },
    );

    expect(result).toEqual({
      ok: true,
      content: '<plugin_results>tool output</plugin_results>',
    });
    expect(mocks.invoke).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { ownerId: OWNER_A, requestId: expect.any(String) },
        proposal: {
          providerId: 'github',
          connectionId: 'conn-1',
          toolName: 'issues.list',
          args: { owner: 'acme', repo: 'widget' },
        },
      }),
    );
    expect(info).toHaveBeenCalledWith('[plugins] chat tool call', {
      authenticated: true,
      tool: 'github.issues.list',
      state: 'completed',
      findings: 1,
      evidence: 1,
    });
    const logged = JSON.stringify(info.mock.calls);
    expect(logged).not.toContain(ACCESS_TOKEN);
    expect(logged).not.toContain('acme');
  });

  it('refuses a function name the owner no longer has, including write tools', async () => {
    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_create',
        arguments: '{}',
      }),
    ).resolves.toEqual({
      ok: false,
      code: 'UNKNOWN_TOOL',
      content: 'That connected plugin tool is not available for this account.',
    });
    await expect(
      runChatPluginToolCall(authenticatedRequest(), { name: 'plugin_github_secrets_dump', arguments: '{}' }),
    ).resolves.toMatchObject({ ok: false, code: 'UNKNOWN_TOOL' });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('refuses unreadable or oversized arguments without calling the runtime', async () => {
    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_list',
        arguments: '{"owner":',
      }),
    ).resolves.toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_list',
        arguments: '["not","an","object"]',
      }),
    ).resolves.toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_list',
        arguments: 'x'.repeat(20_000),
      }),
    ).resolves.toMatchObject({ ok: false, code: 'INVALID_TOOL_ARGUMENTS' });
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it('re-verifies the caller and never trusts a guest or a failed verification', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const guestRequest = new Request('https://kavora.test/api/chat', { method: 'POST' });
    await expect(
      runChatPluginToolCall(guestRequest, { name: 'plugin_github_issues_list', arguments: '{}' }),
    ).resolves.toMatchObject({ ok: false, code: 'UNAUTHENTICATED' });

    mocks.requireVerifiedPluginUser.mockRejectedValue(
      new PluginConnectionError('UNAUTHENTICATED', ACCESS_TOKEN, { status: 401 }),
    );
    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_list',
        arguments: '{}',
      }),
    ).resolves.toMatchObject({ ok: false, code: 'UNAUTHENTICATED' });
    expect(mocks.discover).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(ACCESS_TOKEN);
  });

  it('reports a runtime failure as a safe sentence the model can relay', async () => {
    mocks.invoke.mockResolvedValue({
      result: {
        state: 'failed',
        findings: [],
        evidence: [],
        errors: [{ code: 'RATE_LIMITED', message: 'upstream body', retryable: true }],
        pendingApprovals: [],
      },
    });

    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_list',
        arguments: '{}',
      }),
    ).resolves.toEqual({
      ok: false,
      code: 'RATE_LIMITED',
      content: 'The connected plugin tool could not complete this request (RATE_LIMITED).',
    });
  });

  it('never runs a tool that policy suspended for approval', async () => {
    mocks.invoke.mockResolvedValue({
      result: {
        state: 'awaiting-approval',
        findings: [],
        evidence: [],
        errors: [],
        pendingApprovals: [{ stepId: 'step-1' }],
      },
    });

    await expect(
      runChatPluginToolCall(authenticatedRequest(), {
        name: 'plugin_github_issues_list',
        arguments: '{}',
      }),
    ).resolves.toMatchObject({ ok: false, code: 'APPROVAL_REQUIRED' });
  });
});

describe('streamed tool activity bridge', () => {
  it('maps runtime step events to one start/settle pair per step, in order', async () => {
    mocks.orchestrate.mockImplementation(async ({ onEvent }: { onEvent?: (e: unknown) => void }) => {
      onEvent?.({
        type: 'step',
        phase: 'started',
        stepId: 's1',
        providerId: 'github',
        toolName: 'issues.list',
        label: 'GitHub · issues.list',
      });
      onEvent?.({
        type: 'step',
        phase: 'succeeded',
        stepId: 's1',
        providerId: 'github',
        toolName: 'issues.list',
        label: 'GitHub · issues.list',
        durationMs: 184,
      });
      return {
        result: { promptBlock: '<plugin_results>safe finding</plugin_results>', errors: [] },
        discovery: discovery([view(githubTools())]),
      };
    });
    const seen: unknown[] = [];

    await runChatPluginContext(authenticatedRequest(), 'List issues in acme/widget', undefined, {
      onToolActivity: (activity) => seen.push(activity),
    });

    expect(seen).toEqual([
      {
        phase: 'start',
        name: 'github.issues.list',
        provider: 'github',
        label: 'GitHub · issues.list',
      },
      {
        phase: 'end',
        name: 'github.issues.list',
        provider: 'github',
        label: 'GitHub · issues.list',
        state: 'succeeded',
      },
    ]);
  });

  it('settles an announced step when the runtime throws mid-discovery', async () => {
    mocks.orchestrate.mockImplementation(async ({ onEvent }: { onEvent?: (e: unknown) => void }) => {
      onEvent?.({
        type: 'step',
        phase: 'started',
        stepId: 's1',
        providerId: 'github',
        toolName: 'issues.list',
        label: 'GitHub · issues.list',
      });
      throw new PluginConnectionError('PERSISTENCE_UNAVAILABLE', 'storage exploded', { status: 500 });
    });
    const seen: { phase: string; state?: string }[] = [];
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await runChatPluginContext(authenticatedRequest(), 'List issues in acme/widget', undefined, {
      onToolActivity: (activity) => seen.push(activity as { phase: string; state?: string }),
    });

    // Never leave the spinner up: the open step is settled, exactly once.
    expect(seen.map((activity) => activity.phase)).toEqual(['start', 'end']);
    expect(seen[1]?.state).toBe('failed');
  });

  it('emits no activity for events that are not steps', async () => {
    mocks.orchestrate.mockImplementation(async ({ onEvent }: { onEvent?: (e: unknown) => void }) => {
      onEvent?.({ type: 'discovery', stepId: 's1' });
      onEvent?.({ type: 'step', phase: 'skipped', stepId: 's2', providerId: 'github', toolName: 'x', label: 'y' });
      return {
        result: { promptBlock: null, errors: [] },
        discovery: discovery([]),
      };
    });
    const seen: unknown[] = [];

    await runChatPluginContext(authenticatedRequest(), 'List issues', undefined, {
      onToolActivity: (activity) => seen.push(activity),
    });

    // A settle without an announcement would render a result with no line.
    expect(seen).toEqual([]);
  });
});
