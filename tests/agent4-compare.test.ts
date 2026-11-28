import { afterEach, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/compare/route';
import { requestComparison } from '@/features/compare/compare-engine';
import { defaultState, saveProviderState } from '@/features/providers/provider-store';
import { BUILT_IN_LIVE_ENDPOINT, providers } from '@/lib/ai/provider-client';

const stream = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ai/provider-client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/ai/provider-client')>()),
  streamProvider: stream,
}));

const slots = ['kavora-pro', 'kavora-light', 'kavora'] as const;
const prompt = 'Hello!';

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  stream.mockReset();
});

it('sends each BYOK comparison slot with its configured upstream model', async () => {
  saveProviderState(localStorage, {
    ...defaultState,
    activeProvider: 'openai',
    keys: { openai: 'compare-test-placeholder' },
    models: { openai: { kavora: 'gpt-4.1', pro: 'gpt-4.1-mini' } },
  });
  stream.mockImplementation(async function* () {
    yield 'An upstream response.';
  });
  const fetcher = vi.fn<typeof fetch>((url, init) =>
    POST(new Request(new URL(String(url), 'http://example.test'), init)),
  );
  vi.stubGlobal('fetch', fetcher);

  const comparison = await requestComparison(prompt, [...slots]);

  expect(fetcher).toHaveBeenCalledTimes(1);
  const [, init] = fetcher.mock.calls[0];
  expect(new Headers(init?.headers).has('x-kavora-model')).toBe(false);
  expect(stream.mock.calls.map(([connection]) => connection.model)).toEqual([
    'gpt-4.1-mini',
    'gpt-4.1-nano',
    'gpt-4.1',
  ]);
  expect(comparison.results.map((result) => result.modelId)).toEqual(slots);
  expect(JSON.stringify(comparison)).not.toContain('compare-test-placeholder');
});

it.each([
  { upstreamAvailable: true, expectedMode: 'live' },
  { upstreamAvailable: false, expectedMode: 'synthesizer' },
])(
  'reports $expectedMode from the production no-key chat stream',
  async ({ upstreamAvailable, expectedMode }) => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    for (const { env } of Object.values(providers)) vi.stubEnv(env, '');
    const fetcher = vi.fn<typeof fetch>(async () =>
      upstreamAvailable
        ? Response.json({ choices: [{ message: { content: 'Built-in live reply.' } }] })
        : new Response(null, { status: 400 }),
    );
    vi.stubGlobal('fetch', fetcher);

    const response = await POST(
      new Request('http://example.test/api/compare', {
        method: 'POST',
        body: JSON.stringify({ prompt, models: slots.slice(0, 2) }),
      }),
    );

    expect(response.status).toBe(200);
    expect(fetcher.mock.calls.filter(([url]) => url === BUILT_IN_LIVE_ENDPOINT)).toHaveLength(2);
    const { results } = await response.json();
    expect(results.map(({ mode }: { mode: string }) => mode)).toEqual([expectedMode, expectedMode]);
    if (upstreamAvailable) expect(results[0].response).toBe('Built-in live reply.');
  },
);

it('honors a legacy single-model override only for the first slot', async () => {
  stream.mockImplementation(async function* () {
    yield 'An upstream response.';
  });
  const response = await POST(
    new Request('http://example.test/api/compare', {
      method: 'POST',
      headers: {
        'x-kavora-provider': 'openai',
        'x-kavora-api-key': 'compare-test-placeholder',
        'x-kavora-model': 'legacy-model',
      },
      body: JSON.stringify({ prompt, models: slots }),
    }),
  );

  expect(response.status).toBe(200);
  expect(stream.mock.calls.map(([connection]) => connection.model)).toEqual([
    'legacy-model',
    'gpt-4.1-nano',
    'gpt-4.1-mini',
  ]);
});
