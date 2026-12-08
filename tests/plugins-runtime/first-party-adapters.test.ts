import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listAdapters, resetAdapterRegistry } from '@/server/plugins/registry/adapters';
import { PROVIDER_CATALOG } from '@/server/plugins/registry/registry';
import { listPluginProviderDescriptors } from '@/server/plugins/providers/registry';
import { bootstrapPluginAdapters } from '@/server/plugins/adapters/bootstrap';
import { firstPartyToolCatalog, GitHubAdapter } from '@/server/plugins/adapters/first-party';

describe('first-party plugin adapter bootstrap', () => {
  beforeEach(() => resetAdapterRegistry());

  it('registers the five OAuth-backed first-party runtime adapters exactly once', () => {
    bootstrapPluginAdapters();
    bootstrapPluginAdapters();

    const providerIds = listAdapters()
      .map(({ providerId }) => providerId)
      .sort();
    expect(providerIds).toEqual(['figma', 'github', 'linear', 'supabase', 'vercel']);
    expect(PROVIDER_CATALOG.map(({ providerId }) => providerId)).toEqual([
      'github',
      'supabase',
      'linear',
      'vercel',
      'figma',
      'generic-mcp',
    ]);
    expect(
      providerIds.every((providerId) =>
        PROVIDER_CATALOG.some((entry) => entry.providerId === providerId),
      ),
    ).toBe(true);
    const oauthDescriptors = listPluginProviderDescriptors({});
    for (const descriptor of oauthDescriptors) {
      const catalogEntry = PROVIDER_CATALOG.find((entry) => entry.providerId === descriptor.id);
      expect(catalogEntry?.authKind).toBe('oauth');
      expect(catalogEntry?.defaultScopes).toEqual(descriptor.defaultScopes);
    }
  });

  it('discovers only read-only tools until write scopes and approval UX are explicitly supported', async () => {
    bootstrapPluginAdapters();
    const adapters = listAdapters();
    for (const adapter of adapters) {
      const tools = await adapter.discoverTools({
        connection: {
          connectionId: 'connection-1',
          providerId: adapter.providerId,
          ownerId: 'e30dc254-3b77-4da7-a6c3-c59e2e8d0a0a',
          state: 'connected',
          credentialHandle: 'opaque-handle',
          grantedScopes: [],
          createdAt: '2026-01-01T00:00:00.000Z',
        },
      });
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.every((tool) => tool.readOnly && tool.riskClass === 'read')).toBe(true);
    }
  });

  it('does not make provider network requests while discovering tool schemas', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    bootstrapPluginAdapters();
    await Promise.all(
      listAdapters().map((adapter) =>
        adapter.discoverTools({
          connection: {
            connectionId: 'connection-1',
            providerId: adapter.providerId,
            ownerId: 'e30dc254-3b77-4da7-a6c3-c59e2e8d0a0a',
            state: 'connected',
            credentialHandle: 'opaque-handle',
            grantedScopes: [],
            createdAt: '2026-01-01T00:00:00.000Z',
          },
        }),
      ),
    );
    expect(fetch).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it('describes own-repository listing without requiring a username and bounds the page size', () => {
    const reposList = firstPartyToolCatalog('github').find((entry) => entry.toolName === 'repos.list');

    expect(reposList).toBeDefined();
    expect(reposList?.description).toContain(
      "If the user asks for their OWN repositories, do not ask for a username. Call this tool with no parameters to fetch the authenticated user's repositories.",
    );
    expect(reposList?.inputSchema.required).toEqual([]);
    expect(reposList?.inputSchema.properties.owner).toBeDefined();
    expect(reposList?.inputSchema.properties.perPage).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 30,
    });
    expect(reposList?.inputSchema.properties.page).toBeUndefined();
  });

  it('lists authenticated GitHub repositories with no arguments and caps the page size', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify([{ full_name: 'acme/widget' }]), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const adapter = new GitHubAdapter();
    const result = await adapter.invoke({
      connection: {
        connectionId: 'connection-1',
        providerId: 'github',
        ownerId: 'e30dc254-3b77-4da7-a6c3-c59e2e8d0a0a',
        state: 'connected',
        credentialHandle: 'opaque-handle',
        grantedScopes: ['offline_access'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      credential: { credentialHandle: 'opaque-handle', accessToken: 'private-test-token' },
      toolName: 'repos.list',
      args: { perPage: 1000 },
      traceId: 'trace-test',
    });

    expect(result).toMatchObject({ ok: true });
    const [url] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://api.github.com/user/repos?per_page=30');
    vi.unstubAllGlobals();
  });

  it('fails a hanging GitHub API request after five seconds', async () => {
    vi.useFakeTimers();
    const fetch = vi.fn<typeof globalThis.fetch>(
      (_input, init) =>
        new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        }),
    );
    vi.stubGlobal('fetch', fetch);
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const adapter = new GitHubAdapter();
    const pending = adapter.invoke({
      connection: {
        connectionId: 'connection-1',
        providerId: 'github',
        ownerId: 'e30dc254-3b77-4da7-a6c3-c59e2e8d0a0a',
        state: 'connected',
        credentialHandle: 'opaque-handle',
        grantedScopes: ['offline_access'],
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      credential: { credentialHandle: 'opaque-handle', accessToken: 'private-test-token' },
      toolName: 'repos.list',
      args: {},
      traceId: 'trace-test',
    });

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toMatchObject({
      ok: false,
      error: { code: 'TIMEOUT', retryable: true },
    });
    expect(fetch).toHaveBeenCalledOnce();
    errorLog.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('invokes GitHub through its fixed HTTPS API origin and never returns authorization material', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      new Response(JSON.stringify({ full_name: 'acme/widget', default_branch: 'main' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetch);
    bootstrapPluginAdapters();
    const adapter = listAdapters().find((candidate) => candidate.providerId === 'github')!;
    const connection = {
      connectionId: 'connection-1',
      providerId: 'github' as const,
      ownerId: 'e30dc254-3b77-4da7-a6c3-c59e2e8d0a0a',
      state: 'connected' as const,
      credentialHandle: 'opaque-handle',
      grantedScopes: ['offline_access'],
      createdAt: '2026-01-01T00:00:00.000Z',
    };
    const result = await adapter.invoke({
      connection,
      credential: { credentialHandle: 'opaque-handle', accessToken: 'private-test-token' },
      toolName: 'repos.get',
      args: { owner: 'acme', repo: 'widget' },
      traceId: 'trace-test',
    });

    expect(result).toMatchObject({ ok: true, output: { data: { full_name: 'acme/widget' } } });
    const [url, init] = fetch.mock.calls[0]!;
    expect(String(url)).toBe('https://api.github.com/repos/acme/widget');
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer private-test-token');
    expect(JSON.stringify(result)).not.toContain('private-test-token');
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'error' });
    vi.unstubAllGlobals();
  });
});
