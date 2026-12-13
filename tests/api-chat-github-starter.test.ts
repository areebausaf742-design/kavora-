// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/chat/route';
import { githubImprovementPrompt } from '@/features/plugins/github-starter';
import {
  BUILT_IN_LIVE_ENDPOINT,
  BUILT_IN_LIVE_MODELS_ENDPOINT,
  providers,
  resetBuiltInLiveModelCache,
} from '@/lib/ai/provider-client';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { buildTokenAad, encryptSecret } from '@/server/plugins/connections/crypto';
import {
  createPluginConnectionService,
  setPluginConnectionServiceForTests,
} from '@/server/plugins/connections/service';
import {
  fullProviderTestEnv,
  InMemoryPluginConnectionStore,
  makeTestEncryptionKeyHex,
  USER_A_ID,
} from './plugins-connections/helpers';

afterEach(() => {
  setPluginConnectionServiceForTests(null);
  resetBuiltInLiveModelCache();
  resetRateLimitStore();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('registers only the four repository reads on the GitHub starter and uses the owner’s decrypted token', async () => {
  const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  for (const provider of Object.values(providers)) vi.stubEnv(provider.env, '');
  vi.stubEnv('POLLINATIONS_API_KEY', '');
  const store = new InMemoryPluginConnectionStore();
  const token = 'synthetic-github-bearer';
  const encrypted = encryptSecret(token, buildTokenAad('access_token', USER_A_ID, 'github'), env);
  await store.upsertConnection({
    ownerId: USER_A_ID,
    provider: 'github',
    providerAccountId: '42',
    providerAccountLabel: 'octo',
    providerAccountEmail: null,
    accountMetadata: {},
    accessTokenEncrypted: encrypted.envelope,
    refreshTokenEncrypted: null,
    encryptionKeyId: encrypted.keyId,
    grantedScopes: ['offline_access'],
    tokenExpiresAt: null,
    refreshTokenExpiresAt: null,
  });
  setPluginConnectionServiceForTests(createPluginConnectionService({ store, env }));

  const reads: { path: string; authorized: boolean; method?: string }[] = [];
  const completions: {
    tools?: { function: { name: string } }[];
    messages: unknown;
    model: string;
  }[] = [];
  const repo = '/repos/octo/widget-';
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const url = new URL(input);
    if (url.pathname === '/auth/v1/user') return Response.json({ id: USER_A_ID });
    if (url.pathname === '/rest/v1/kavora_plugin_connection_events') return new Response(null);
    if (url.origin === 'https://api.github.com') {
      reads.push({
        path: url.pathname,
        method: init?.method,
        authorized: new Headers(init?.headers).get('authorization') === `Bearer ${token}`,
      });
      if (url.pathname === repo)
        return Response.json({ name: 'widget-', description: 'Tiny widgets' });
      if (url.pathname === `${repo}/readme`) {
        return Response.json({
          type: 'file',
          path: 'README.md',
          encoding: 'base64',
          content: Buffer.from('Install with npm ci').toString('base64'),
        });
      }
      if (url.pathname === `${repo}/contents`)
        return Response.json([{ type: 'dir', path: 'tests' }]);
      if (url.pathname === `${repo}/issues`)
        return Response.json([{ number: 7, title: 'Flaky test' }]);
      if (url.pathname === `${repo}/contents/tests/widget.spec.ts`) {
        return new Response(`Private upstream details: ${token}`, { status: 403 });
      }
      return new Response(null, { status: 404 });
    }
    if (url.href === BUILT_IN_LIVE_MODELS_ENDPOINT) {
      return Response.json({
        data: [
          { id: 'catalog/plain', category: 'text' },
          { id: 'catalog/with-tools', category: 'text', supported_parameters: ['tools'] },
        ],
      });
    }
    if (url.href === BUILT_IN_LIVE_ENDPOINT) {
      completions.push(JSON.parse(String(init?.body)));
      const call = {
        index: 0,
        id: 'call_1',
        type: 'function',
        function: {
          name: 'plugin_github_files_get',
          arguments: JSON.stringify({
            owner: 'octo',
            repo: 'widget-',
            path: 'tests/widget.spec.ts',
          }),
        },
      };
      const frame = {
        choices: [
          {
            delta: { content: 'Please paste the README.', tool_calls: [call] },
            finish_reason: 'tool_calls',
          },
        ],
      };
      return new Response(`data: ${JSON.stringify(frame)}\n\ndata: [DONE]\n\n`);
    }
    throw new Error('Unexpected network request');
  });

  const githubReview = 'octo/widget-';
  const content = githubImprovementPrompt(githubReview);
  const response = await POST(
    new Request('https://kavora.example/api/chat', {
      method: 'POST',
      headers: { authorization: 'Bearer synthetic-session', 'x-kavora-default-live': 'true' },
      body: JSON.stringify({ githubReview, messages: [{ role: 'user', content }] }),
    }),
  );
  const stream = await response.text();
  expect(completions[0]?.tools?.map((tool) => tool.function.name).sort()).toEqual([
    'plugin_github_directories_list',
    'plugin_github_files_get',
    'plugin_github_issues_list',
    'plugin_github_repos_get',
  ]);
  for (const tool of completions[0]?.tools ?? []) {
    expect(tool.function).toMatchObject({
      parameters: { properties: { owner: { enum: ['octo'] }, repo: { enum: ['widget-'] } } },
    });
  }
  expect(completions[0]?.model).toBe('catalog/with-tools');
  const messages = JSON.stringify(completions[0]?.messages);
  for (const finding of ['Tiny widgets', 'Install with npm ci', 'tests/', 'Flaky test']) {
    expect(messages).toContain(finding);
  }
  expect(reads.map(({ path }) => path).sort()).toEqual([
    repo,
    `${repo}/contents`,
    `${repo}/contents/tests/widget.spec.ts`,
    `${repo}/issues`,
    `${repo}/readme`,
  ]);
  expect(reads.every(({ authorized, method }) => authorized && method === 'GET')).toBe(true);

  // A denied model-requested read must settle in progress and end the turn
  // with the same safe reason, not start a tool-free “please paste” round.
  expect(completions).toHaveLength(1);
  const events = stream
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)));
  const failed = events.find((event) => event.type === 'tool_result' && event.state === 'failed');
  expect(failed?.reason).toMatch(/^GitHub access failed: .*permissions/);
  expect(events).toContainEqual({ type: 'delta', content: failed.reason });
  expect(events.at(-1)?.type).toBe('done');
  expect(stream + JSON.stringify(completions)).not.toContain(token);
  expect(stream).not.toContain('Private upstream details');
  expect(stream).not.toContain('Please paste');
});
