// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  runServerDagWorkflow,
  WORKFLOW_TEMPLATES,
} from '../src/features/workflows/workflow-engine';
import { summarizeServerTelemetry } from '../src/features/analytics/AnalyticsDashboard';
import { executeStep, validateWorkflow } from '../src/server/orchestrator/dag-runner';
const template = WORKFLOW_TEMPLATES[0];
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('server workflow integration', () => {
  it('posts dependency nodes and maps real spans and tokens into a deliverable', async () => {
    const fetcher = vi.fn(async () =>
      Response.json({
        traceId: 'trace-live',
        durationMs: 45,
        results: Object.fromEntries(
          template.steps.map((s) => [
            s.index,
            { output: `Result ${s.heading}`, promptTokens: 10, completionTokens: 20 },
          ]),
        ),
        spans: template.steps.map((s) => ({ stepId: s.index, durationMs: 5.5 })),
      }),
    );
    vi.stubGlobal('fetch', fetcher);
    const run = await runServerDagWorkflow(template, template.objective);
    const [url, options] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('/api/workflows/execute');
    expect(JSON.parse(options.body as string).steps[2].dependsOn).toEqual(['01', '02']);
    expect(run.id).toBe('trace-live');
    expect(run.steps[0].durationMs).toBe(5.5);
    expect(run.metrics.totalTokens).toBe(120);
    expect(run.deliverable.markdown).toContain('Result Requirements');
  });
  it('falls back only when fetch is unavailable, and surfaces server failures', async () => {
    vi.stubGlobal('fetch', undefined);
    expect((await runServerDagWorkflow(template, template.objective)).steps).toHaveLength(4);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 })),
    );
    await expect(runServerDagWorkflow(template, template.objective)).rejects.toThrow('503');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw Error('offline');
      }),
    );
    await expect(runServerDagWorkflow(template, template.objective)).rejects.toThrow('unavailable');
  });
  it('rejects malformed successes and invalid input', async () => {
    const fetcher = vi.fn(async () => Response.json({}));
    vi.stubGlobal('fetch', fetcher);
    await expect(runServerDagWorkflow(template, '')).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(runServerDagWorkflow(template, template.objective)).rejects.toThrow(
      'Invalid server',
    );
  });
  it.each(['openai', 'anthropic', 'gemini', 'groq', 'openrouter'] as const)(
    'supports %s BYOK with capped output and measured usage',
    async (provider) => {
      const fetcher = vi.fn(async () =>
        Response.json({
          choices: [{ message: { content: 'answer' } }],
          content: [{ type: 'text', text: 'answer' }],
          candidates: [{ content: { parts: [{ text: 'answer' }] } }],
          usage: { prompt_tokens: 3, completion_tokens: 4, input_tokens: 3, output_tokens: 4 },
          usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 4 },
        }),
      );
      vi.stubGlobal('fetch', fetcher);
      const dag = validateWorkflow({
        perRequestTokens: 1000,
        perPipelineTokens: 2000,
        steps: [
          {
            id: 'one',
            dependsOn: [],
            provider,
            model: 'example-model',
            apiKey: 'secret-key-example',
            prompt: 'Hello',
            maxTokens: 40,
          },
        ],
      });
      const result = await executeStep(dag.steps[0], 'Hello', new AbortController().signal);
      expect(result).toEqual({ output: 'answer', promptTokens: 3, completionTokens: 4 });
      const [url, options] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
      expect(url).toMatch(/^https:/);
      const body = JSON.parse(options.body as string);
      expect(provider === 'gemini' ? body.generationConfig.maxOutputTokens : body.max_tokens).toBe(
        40,
      );
    },
  );
});
describe('server telemetry summary', () => {
  it('preserves live percentiles and circuit states, discards trace payloads', () => {
    const data = {
      latencyMs: { p50: 10, p95: 30, p99: 40 },
      circuits: { groq: { state: 'HALF_OPEN' } },
      tokens: { prompt: 12, completion: 8 },
      traces: ['private'],
    };
    const summary = summarizeServerTelemetry(data);
    expect(summary?.latencyMs.p95).toBe(30);
    expect(summary?.circuits.groq.state).toBe('HALF_OPEN');
    expect(summary).not.toHaveProperty('traces');
  });
  it('rejects missing or malformed measurements rather than fabricating metrics', () => {
    for (const data of [
      null,
      {},
      { latencyMs: {}, tokens: {}, circuits: {} },
      {
        latencyMs: { p50: -1, p95: 0, p99: 0 },
        tokens: { prompt: 0, completion: 0 },
        circuits: {},
      },
    ])
      expect(summarizeServerTelemetry(data)).toBeNull();
  });
});
