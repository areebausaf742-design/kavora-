// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  getPluginProvider,
  listPluginProviderDescriptors,
} from '@/server/plugins/providers/registry';
import { createPluginConnectionService } from '@/server/plugins/connections/service';
import type { PluginConnectionMode, PluginProviderId } from '@/server/plugins/connections/types';
import {
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
  USER_A_ID,
} from './helpers';

/**
 * The marketplace must never render a Connect button that silently does
 * nothing. Every provider therefore declares how it is connected:
 *
 * - GitHub / Vercel / Linear / Figma: OAuth redirect, implemented in code, and
 *   only startable when the deployment holds that provider's client
 *   credentials (a missing credential is a configuration problem, reported with
 *   `503 PROVIDER_NOT_CONFIGURED`, not a broken button).
 * - Supabase: Personal Access Token, no OAuth credentials required.
 */

const env = fullProviderTestEnv(makeTestEncryptionKeyHex());

/** Untouched descriptor for the provider patched in the last test. */
const originalDescribe = getPluginProvider('linear').describe.bind(getPluginProvider('linear'));

const EXPECTED: Array<{ id: PluginProviderId; mode: PluginConnectionMode }> = [
  { id: 'github', mode: 'oauth' },
  { id: 'supabase', mode: 'pat' },
  { id: 'vercel', mode: 'oauth' },
  { id: 'linear', mode: 'oauth' },
  { id: 'figma', mode: 'oauth' },
];

function startRequest(): Request {
  return new Request(`${TEST_ORIGIN}/api/tools`, {
    method: 'POST',
    headers: { origin: TEST_ORIGIN, 'content-type': 'application/json' },
  });
}

describe('plugin provider implementation catalog', () => {
  it.each(EXPECTED)('describes $id as an implemented $mode provider', ({ id, mode }) => {
    const descriptor = getPluginProvider(id).describe(env);
    expect(descriptor.implemented).toBe(true);
    expect(descriptor.connectionMode).toBe(mode);
    // OAuth providers fall back to the legacy `configured` signal, which the
    // marketplace reads as "credentials exist" when `oauthConfigured` is absent.
    if (mode === 'oauth') expect(descriptor.configured).toBe(true);
    expect(descriptor.authFlow).toBe(
      mode === 'pat' ? 'personal_access_token' : 'oauth2_authorization_code',
    );
  });

  it('does not require OAuth client credentials for the token provider', () => {
    const bareEnv = {
      ...env,
      KAVORA_PLUGIN_SUPABASE_CLIENT_ID: '',
      KAVORA_PLUGIN_SUPABASE_CLIENT_SECRET: '',
      SUPABASE_CLIENT_ID: '',
      SUPABASE_CLIENT_SECRET: '',
    };
    const descriptor = getPluginProvider('supabase').describe(bareEnv);
    // The card stays connectable even without OAuth app credentials, and the
    // optional OAuth app is reported separately for operators.
    expect(descriptor.configured).toBe(true);
    expect(descriptor.oauthConfigured).toBe(false);
    expect(descriptor.connectionMode).toBe('pat');
  });

  it('reports every provider in the list payload the marketplace consumes', () => {
    const providers = listPluginProviderDescriptors(env);
    const byMode = Object.fromEntries(providers.map((p) => [p.id, p.connectionMode]));
    expect(byMode).toEqual({
      github: 'oauth',
      supabase: 'pat',
      vercel: 'oauth',
      linear: 'oauth',
      figma: 'oauth',
    });
    // Configured providers are connectable, so no card is disabled in a fully
    // configured deployment.
    for (const provider of providers) expect(provider.configured).toBe(true);
  });

  it.each(['github', 'vercel', 'linear', 'figma'] as const)(
    'fails %s OAuth start with an actionable 503 when its credentials are missing',
    async (provider) => {
      const bareEnv = {
        ...fullProviderTestEnv(makeTestEncryptionKeyHex()),
        [provider === 'github'
          ? 'KAVORA_PLUGIN_GITHUB_CLIENT_ID'
          : `KAVORA_PLUGIN_${provider.toUpperCase()}_CLIENT_ID`]: '',
      };
      const service = createPluginConnectionService({
        store: new InMemoryPluginConnectionStore(),
        env: bareEnv,
      });

      await expect(
        service.startConnection(
          USER_A_ID,
          { action: 'plugin.connection.start', provider },
          startRequest(),
        ),
      ).rejects.toMatchObject({ code: 'PROVIDER_NOT_CONFIGURED', status: 503 });
    },
  );

  it('refuses an adapter explicitly marked unimplemented (Coming soon contract)', async () => {
    // The registry instance the service uses is the same module instance: patch
    // the adapter in place so this stays coherent with production code.
    const provider = getPluginProvider('linear');
    const describeSpy = vi.spyOn(provider, 'describe').mockImplementation((source) => ({
      ...originalDescribe(source),
      implemented: false,
      connectionMode: 'unavailable',
      notes: 'Coming soon',
    }));

    const service = createPluginConnectionService({
      store: new InMemoryPluginConnectionStore(),
      env,
    });
    await expect(
      service.startConnection(
        USER_A_ID,
        { action: 'plugin.connection.start', provider: 'linear' },
        startRequest(),
      ),
    ).rejects.toMatchObject({ code: 'PROVIDER_NOT_IMPLEMENTED', status: 503 });

    describeSpy.mockRestore();
  });
});
