// @vitest-environment node
/**
 * One connection lookup per chat turn.
 *
 * Discovery used to call every first-party adapter, and each adapter issued its
 * own `GET /rest/v1/kavora_plugin_connections?owner_id=eq.…&provider=eq.…`.
 * Five providers therefore meant five PostgREST round trips before the model
 * was ever asked. The chat bridge now supplies one owner-scoped read and fans
 * it out to the adapters.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PluginProviderAdapter } from '@/server/plugins/contracts';

const mocks = vi.hoisted(() => ({
  isServerProvidersEnabled: vi.fn(() => true),
  requireVerifiedPluginUser: vi.fn(),
  hasBearerAuthorization: vi.fn(() => true),
  listConnections: vi.fn(),
  bootstrapPluginAdapters: vi.fn(),
  listAdapters: vi.fn(),
  createPluginRuntime: vi.fn(),
  orchestrate: vi.fn(),
}));

vi.mock('@/lib/ai/rate-limit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/rate-limit')>()),
  isServerProvidersEnabled: mocks.isServerProvidersEnabled,
}));
vi.mock('@/server/plugins/connections/auth', () => ({
  requireVerifiedPluginUser: mocks.requireVerifiedPluginUser,
  hasBearerAuthorization: mocks.hasBearerAuthorization,
}));
vi.mock('@/server/plugins/connections/service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/plugins/connections/service')>()),
  getPluginConnectionService: () => ({ listConnections: mocks.listConnections }),
}));
vi.mock('@/server/plugins/adapters/bootstrap', () => ({
  bootstrapPluginAdapters: mocks.bootstrapPluginAdapters,
}));
vi.mock('@/server/plugins/registry/adapters', () => ({ listAdapters: mocks.listAdapters }));
vi.mock('@/server/plugins/runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/server/plugins/runtime')>()),
  createPluginRuntime: mocks.createPluginRuntime,
}));

import { firstPartyAdapterReader } from '@/server/plugins/chat';

const OWNER = '11111111-1111-4111-8111-111111111111';

function adapter(providerId: PluginProviderAdapter['providerId']): PluginProviderAdapter {
  return {
    providerId,
    isAvailable: () => true,
    listConnections: vi.fn(async () => {
      throw new Error('adapters must not query independently when a shared reader exists');
    }),
    discoverTools: vi.fn(async () => []),
    invoke: vi.fn(),
    verifyConnection: vi.fn(),
  } as unknown as PluginProviderAdapter;
}

const providers = ['github', 'supabase', 'vercel', 'linear', 'figma'] as const;

beforeEach(() => {
  mocks.listConnections.mockReset();
  mocks.requireVerifiedPluginUser.mockReset();
  mocks.requireVerifiedPluginUser.mockResolvedValue({ id: OWNER, email: 'a@example.test' });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('first-party connection fan-out', () => {
  it('reads the owner’s connections exactly once, however many adapters are registered', async () => {
    mocks.listConnections.mockResolvedValue({
      ok: true,
      connections: [
        {
          id: 'c-github',
          provider: 'github',
          status: 'connected',
          scopes: ['repo'],
          account: { id: 'gh-1', label: 'acme', email: null, metadata: {} },
          connectedAt: '2026-01-01T00:00:00.000Z',
          expiresAt: '2027-01-01T00:00:00.000Z',
        },
        {
          id: 'c-linear',
          provider: 'linear',
          status: 'connected',
          scopes: ['read'],
          account: { id: 'lin-1', label: 'acme', email: null, metadata: {} },
          connectedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const adapterMap = new Map(providers.map((id) => [id, adapter(id)] as const));
    const read = firstPartyAdapterReader();

    const identities = await read({ ownerId: OWNER, adapters: adapterMap });

    expect(mocks.listConnections).toHaveBeenCalledTimes(1);
    expect(mocks.listConnections).toHaveBeenCalledWith(OWNER, { signal: undefined });
    expect(identities.map((identity) => identity.connectionId).sort()).toEqual([
      'c-github',
      'c-linear',
    ]);
    expect(identities.every((identity) => identity.ownerId === OWNER)).toBe(true);
    // The adapters themselves were never asked to query.
    for (const [, entry] of adapterMap) {
      expect(entry.listConnections).not.toHaveBeenCalled();
    }
  });

  it('returns an empty list (never a failure) when storage is unavailable', async () => {
    mocks.listConnections.mockRejectedValue(new Error('storage down'));
    const read = firstPartyAdapterReader();
    await expect(
      read({ ownerId: OWNER, adapters: new Map(providers.map((id) => [id, adapter(id)] as const)) }),
    ).resolves.toEqual([]);
  });

  it('asks a non-store-backed provider adapter directly (unchanged for MCP/future providers)', async () => {
    mocks.listConnections.mockResolvedValue({ ok: true, connections: [] });
    const mcp = adapter('generic-mcp');
    vi.mocked(mcp.listConnections).mockResolvedValue([
      {
        connectionId: 'mcp-1',
        providerId: 'generic-mcp',
        ownerId: OWNER,
        state: 'connected',
        credentialHandle: 'mcp-1',
        grantedScopes: [],
        createdAt: new Date().toISOString(),
      },
    ]);
    const adapterMap = new Map([['generic-mcp', mcp] as const]);
    const read = firstPartyAdapterReader();

    const identities = await read({ ownerId: OWNER, adapters: adapterMap });
    expect(identities.map((identity) => identity.connectionId)).toEqual(['mcp-1']);
    expect(mocks.listConnections).toHaveBeenCalledTimes(1);
  });
});
