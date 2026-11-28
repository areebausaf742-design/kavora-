import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '../src/app/api/compare/route';
import { requestComparison } from '../src/features/compare/compare-engine';
import { runEvalCase, runLiveEvalCase, DEFAULT_EVAL_CASES } from '../src/features/evals/eval-runner';
import { PROVIDER_STORAGE_KEY } from '../src/features/providers/provider-store';
const stream = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/ai/provider-client', async importOriginal => ({
  ...await importOriginal<typeof import('../src/lib/ai/provider-client')>(), streamProvider: stream,
}));
const input = { prompt: 'Explain binary search.', models: ['kavora', 'kavora-pro'] };
const request = (body: unknown = input, headers?: HeadersInit) => POST(new Request('http://example.test/api/compare', { method: 'POST', body: JSON.stringify(body), headers }));
const activate = () => localStorage.setItem(PROVIDER_STORAGE_KEY, JSON.stringify({ activeProvider: 'groq', keys: { groq: 'test-secret-key' } }));
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.clearAllMocks(); });
describe('live comparisons', () => {
  it('retains deterministic fallback without configured keys', async () => {
    for (const key of ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'GROQ_API_KEY', 'OPENROUTER_API_KEY']) vi.stubEnv(key, '');
    const response = await request();
    expect(response.status).toBe(200);
    expect((await response.json()).results).toHaveLength(2);
    expect(stream).not.toHaveBeenCalled();
  });
  it.each(['openai', 'anthropic', 'gemini', 'groq', 'openrouter'])('streams %s BYOK and scores actual output', async provider => {
    stream.mockImplementation(async function* () { yield 'Real answer. Because evidence matters, test it.'; });
    const response = await request(input, { 'x-kavora-provider': provider, 'x-kavora-api-key': 'test-secret-key', 'x-kavora-model': 'test-model' });
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.results[0].mode).toBe('live');
    expect(data.results[0].response).toContain('Real answer');
    expect(data.results[0].latencyMs).toBeGreaterThan(0);
    expect(data.results[0].tokensPerSecond).toBeGreaterThan(0);
    expect(data.results[0].tokenUsage).toBe('estimated');
    expect(stream.mock.calls[0][0]).toEqual({ provider, apiKey: 'test-secret-key', model: 'test-model' });
    expect(JSON.stringify(data)).not.toContain('test-secret-key');
  });
  it('supports body credentials and env keys, selecting a distinct default model per slot', async () => {
    stream.mockImplementation(async function* () { yield 'Live'; });
    expect((await request({ ...input, provider: 'groq', apiKey: 'test-secret-key' })).status).toBe(200);
    expect(stream.mock.calls[0][0].model).not.toBe(stream.mock.calls[1][0].model);
    vi.stubEnv('GROQ_API_KEY', 'env-secret-key'); stream.mockClear();
    expect((await request()).status).toBe(200);
    expect(stream.mock.calls[0][0].apiKey).toBe('env-secret-key');
  });
  it('validates credentials and sanitizes provider failures', async () => {
    expect((await request(input, { 'x-kavora-provider': 'unknown' })).status).toBe(400);
    stream.mockImplementation(async function* () { throw Error('sensitive-key'); yield ''; });
    const response = await request({ ...input, providerConfig: { provider: 'groq', apiKey: 'test-secret-key' } });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain('sensitive-key');
  });
  it('forwards active BYOK headers from the compare-engine request helper', async () => {
    activate(); const fetcher = vi.fn(async () => Response.json({ results: [] })); vi.stubGlobal('fetch', fetcher);
    await requestComparison(input.prompt, ['kavora', 'kavora-pro']);
    const [url, options] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/compare');
    expect(new Headers(options.headers).get('x-kavora-api-key')).toBe('test-secret-key');
  });
});
describe('live evaluations', () => {
  it('grades streamed output rather than the canned candidate and forwards headers', async () => {
    activate();
    const events = [{ type: 'delta', content: 'actual-live-output' }, { type: 'meta', usage: { mode: 'live', promptTokens: 5, completionTokens: 8 } }, { type: 'done' }];
    const fetcher = vi.fn(async () => new Response(events.map(e => `data: ${JSON.stringify(e)}\n\n`).join(''))); vi.stubGlobal('fetch', fetcher);
    const testCase = { ...DEFAULT_EVAL_CASES[0], assertions: [{ id: 'live', type: 'contains' as const, value: 'actual-live-output' }] };
    const result = await runLiveEvalCase(testCase, 'Be precise.');
    expect(result.output).toBe('actual-live-output'); expect(result.passed).toBe(true); expect(result.totalTokens).toBe(13);
    const [url, options] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/chat'); expect(new Headers(options.headers).get('x-kavora-provider')).toBe('groq');
    expect(JSON.parse(options.body as string).systemInstructions).toBe('Be precise.');
  });
  it('falls back without an active provider or when offline/incomplete', async () => {
    const testCase = DEFAULT_EVAL_CASES[0];
    expect(await runLiveEvalCase(testCase, '')).toEqual(runEvalCase(testCase));
    activate(); vi.stubGlobal('fetch', vi.fn(async () => { throw Error('offline'); }));
    expect(await runLiveEvalCase(testCase, '')).toEqual(runEvalCase(testCase));
    vi.stubGlobal('fetch', vi.fn(async () => new Response('data: {"type":"delta","content":"partial"}\n\n')));
    expect(await runLiveEvalCase(testCase, '')).toEqual(runEvalCase(testCase));
  });
});
