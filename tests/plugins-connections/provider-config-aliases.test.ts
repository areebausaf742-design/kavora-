// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { getPluginProvider } from '@/server/plugins/providers/registry';

describe('Vercel and Supabase OAuth environment aliases', () => {
  it.each([
    {
      providerId: 'vercel' as const,
      clientIdKey: 'VERCEL_CLIENT_ID',
      clientSecretKey: 'VERCEL_CLIENT_SECRET',
      clientId: 'vercel-alias-client',
    },
    {
      providerId: 'supabase' as const,
      clientIdKey: 'SUPABASE_CLIENT_ID',
      clientSecretKey: 'SUPABASE_CLIENT_SECRET',
      clientId: 'supabase-alias-client',
    },
  ])('recognizes $providerId alias credentials in the provider catalog', ({
    providerId,
    clientIdKey,
    clientSecretKey,
    clientId,
  }) => {
    const provider = getPluginProvider(providerId);
    const env = {
      [clientIdKey]: clientId,
      [clientSecretKey]: `${providerId}-alias-secret`,
    };

    expect(provider.isConfigured(env)).toBe(true);
    expect(provider.describe(env).configured).toBe(true);

    const authorizationUrl = new URL(
      provider.buildAuthorizationUrl({
        env,
        redirectUri: `https://kavora.example/api/tools?action=plugin.connection.callback&provider=${providerId}`,
        state: `${providerId}-state`,
        codeChallenge: `${providerId}-challenge`,
        scopes: provider.validateRequestedScopes(undefined, env),
      }),
    );
    expect(authorizationUrl.searchParams.get('client_id')).toBe(clientId);
  });

  it.each([
    ['vercel', 'VERCEL_CLIENT_ID', 'VERCEL_CLIENT_SECRET'],
    ['supabase', 'SUPABASE_CLIENT_ID', 'SUPABASE_CLIENT_SECRET'],
  ] as const)('keeps %s unconfigured unless both client credentials are present', (id, idKey, secretKey) => {
    const provider = getPluginProvider(id);
    expect(provider.isConfigured({ [idKey]: 'client-only' })).toBe(false);
    expect(provider.isConfigured({ [secretKey]: 'secret-only' })).toBe(false);
  });
});
