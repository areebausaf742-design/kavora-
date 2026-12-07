import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginConnectionError } from '@/server/plugins/connections/errors';
import { OWNER_A } from './fixtures';

const mocks = vi.hoisted(() => ({
  isServerProvidersEnabled: vi.fn(),
  requireVerifiedPluginUser: vi.fn(),
  bootstrapPluginAdapters: vi.fn(),
  listAdapters: vi.fn(),
  createPluginRuntime: vi.fn(),
  orchestrate: vi.fn(),
}));

vi.mock('@/lib/ai/rate-limit', () => ({
  isServerProvidersEnabled: mocks.isServerProvidersEnabled,
}));
vi.mock('@/server/plugins/connections/auth', () => ({
  requireVerifiedPluginUser: mocks.requireVerifiedPluginUser,
}));
vi.mock('@/server/plugins/adapters/bootstrap', () => ({
  bootstrapPluginAdapters: mocks.bootstrapPluginAdapters,
}));
vi.mock('@/server/plugins/registry/adapters', () => ({ listAdapters: mocks.listAdapters }));
vi.mock('@/server/plugins/runtime', () => ({ createPluginRuntime: mocks.createPluginRuntime }));

import { runChatPluginContext } from '@/server/plugins/chat';

function authenticatedRequest() {
  return new Request('https://kavora.test/api/chat', {
    method: 'POST',
    headers: { authorization: 'Bearer verified-test-user-token' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.isServerProvidersEnabled.mockReturnValue(true);
  mocks.requireVerifiedPluginUser.mockResolvedValue({ id: OWNER_A, email: null });
  mocks.listAdapters.mockReturnValue([{ providerId: 'github' }]);
  mocks.createPluginRuntime.mockReturnValue({ orchestrate: mocks.orchestrate });
  mocks.orchestrate.mockResolvedValue({
    result: { promptBlock: '<plugin_results>safe finding</plugin_results>', errors: [] },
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

    expect(first).toContain('safe finding');
    expect(second).toContain('safe finding');
    expect(mocks.bootstrapPluginAdapters).toHaveBeenCalledOnce();
    expect(mocks.createPluginRuntime).toHaveBeenCalledOnce();
    expect(mocks.orchestrate).toHaveBeenCalledWith(
      expect.objectContaining({
        owner: { ownerId: OWNER_A, requestId: expect.any(String) },
        userMessage: 'Find issues in acme/widget',
      }),
    );
  });

  it('logs only a safe error code and continues without context when authentication fails', async () => {
    const accessToken = 'never-log-this-access-token';
    mocks.requireVerifiedPluginUser.mockRejectedValue(
      new PluginConnectionError('UNAUTHENTICATED', accessToken, { status: 401 }),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(runChatPluginContext(authenticatedRequest(), 'hello')).resolves.toBeNull();
    expect(warn).toHaveBeenCalledWith('[plugins] chat context unavailable', {
      code: 'UNAUTHENTICATED',
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(accessToken);
  });

  it('does not authenticate or bootstrap plugins when providers are disabled or the turn is a guest turn', async () => {
    mocks.isServerProvidersEnabled.mockReturnValue(false);
    await expect(runChatPluginContext(authenticatedRequest(), 'hello')).resolves.toBeNull();
    const guestRequest = new Request('https://kavora.test/api/chat', { method: 'POST' });
    await expect(runChatPluginContext(guestRequest, 'hello')).resolves.toBeNull();
    expect(mocks.requireVerifiedPluginUser).not.toHaveBeenCalled();
    expect(mocks.bootstrapPluginAdapters).not.toHaveBeenCalled();
  });
});
