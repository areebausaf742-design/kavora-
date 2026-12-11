// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { forwardedOrigins } from '@/lib/same-origin';
import {
  buildCallbackRedirectLocation,
  resolveExpectedRedirectUri,
  validateReturnToPath,
  verifyCallbackMatchesStoredRedirectUri,
} from '@/server/plugins/connections/redirect';
import { createPluginConnectionService } from '@/server/plugins/connections/service';
import {
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
  USER_A_ID,
} from './helpers';

const expected =
  'https://app.example.com/api/tools?action=plugin.connection.callback&provider=github';

describe('OAuth URL ambiguity and unusual encodings', () => {
  it.each([
    'bad.example/@good.example',
    'good.example#bad',
    'good.example/path',
    'good.example:99999',
    'bad..example',
    'good.example?query',
  ])(
    'ignores malformed forwarded hosts instead of turning them into new valid hosts (%s)',
    (host) => {
      expect(
        forwardedOrigins(
          new Request('http://localhost:3000/api/tools', {
            headers: { 'x-forwarded-host': host, 'x-forwarded-proto': 'https' },
          }),
        ),
      ).toEqual(['http://localhost:3000']);
    },
  );

  it.each(['javascript', 'https/evil', 'https:evil', 'file'])(
    'ignores invalid forwarded protocols (%s)',
    (proto) => {
      expect(
        forwardedOrigins(
          new Request('http://localhost:3000/api/tools', {
            headers: { 'x-forwarded-host': 'app.example.com', 'x-forwarded-proto': proto },
          }),
        ),
      ).toEqual(['http://localhost:3000']);
    },
  );

  it.each([
    '/api/%',
    '/%2f%2fevil.com',
    '/%5cevil.com',
    '/%252f%252fevil.com',
    '/settings?q=%250d%250aInjected',
  ])('rejects malformed or multiply encoded control/redirect paths (%s)', (path) => {
    expect(() => validateReturnToPath(path)).toThrow();
  });

  it('preserves benign percent-encoded UTF-8 paths and normal query values', () => {
    expect(validateReturnToPath('/settings?q=caf%C3%A9&tab=plugins')).toBe(
      '/settings?q=caf%C3%A9&tab=plugins',
    );
  });

  it.each([
    '&state=second',
    '&%73tate=second',
    '&code=second',
    '&iss=one&iss=two',
    '&error=access_denied',
  ])('rejects ambiguous provider callback parameters (%s)', (extra) => {
    expect(() =>
      verifyCallbackMatchesStoredRedirectUri(
        new Request(`${expected}&state=first&code=first${extra}`),
        expected,
        'github',
      ),
    ).toThrow();
  });

  it('does not silently replace an invalid configured base URL with a request header', () => {
    expect(() =>
      resolveExpectedRedirectUri('github', new Request('https://app.example.com/api/tools'), {
        NODE_ENV: 'production',
        KAVORA_PLUGIN_OAUTH_BASE_URL: 'http://public.example.com',
      }),
    ).toThrow();
  });

  it('strips duplicate outcome/provider parameters while retaining unrelated UI state', () => {
    const location = buildCallbackRedirectLocation(
      '/settings?tab=plugins&provider=evil&provider=evil2&plugin_oauth=error&connectionId=old&error=old&code=old&state=old&error_description=old',
      {
        status: 'connected',
        provider: 'github',
        connectionId: 'new',
      },
    );
    const params = new URL(location, 'https://app.example.com').searchParams;
    expect([...params]).toEqual([
      ['tab', 'plugins'],
      ['plugin_oauth', 'connected'],
      ['provider', 'github'],
      ['connectionId', 'new'],
    ]);
  });

  it('rejects duplicate state before consuming the legitimate single-use OAuth state', async () => {
    const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
    const store = new InMemoryPluginConnectionStore();
    const service = createPluginConnectionService({ env, store });
    const started = await service.startConnection(
      USER_A_ID,
      { action: 'plugin.connection.start', provider: 'github' },
      new Request(`${TEST_ORIGIN}/api/tools`, { method: 'POST', headers: { origin: TEST_ORIGIN } }),
    );
    const state = new URL(started.payload.authorizationUrl).searchParams.get('state')!;
    await expect(
      service.handleCallback(
        new Request(
          `${TEST_ORIGIN}/api/tools?action=plugin.connection.callback&provider=github&state=${state}&state=second&code=valid`,
          {
            headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` },
          },
        ),
      ),
    ).rejects.toMatchObject({ code: 'INVALID_CALLBACK', status: 400 });
    expect([...store.oauthStates.values()][0].consumedAt).toBeNull();
  });
});
