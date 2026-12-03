import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as postChat } from '@/app/api/chat/route';
import { GET as getTools, POST as postTools } from '@/app/api/tools/route';
import { createChatStream, runReActLoop } from '@/lib/ai/engine';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import {
  extractResearchTopic,
  fetchLiveIntelligence,
  LIVE_INTELLIGENCE_TIMEOUT_MS,
} from '@/server/tools/live-intelligence';
import {
  analyzeCodeStructure,
  calculateAndVerify,
  executeServerTool,
  listServerTools,
  queryKnowledgeIndex,
  type AnalyzeCodeStructureOutput,
  type CalculateAndVerifyOutput,
  type QueryKnowledgeIndexOutput,
} from '@/server/tools/tool-registry';

async function readSseEvents(
  streamOrResponse: ReadableStream<Uint8Array> | Response,
): Promise<Array<Record<string, unknown>>> {
  const response =
    streamOrResponse instanceof Response ? streamOrResponse : new Response(streamOrResponse);
  const raw = await response.text();
  return raw
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)) as Record<string, unknown>);
}

beforeEach(() => {
  resetRateLimitStore();
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Server Tool Registry — calculate_and_verify', () => {
  it('evaluates mathematical expressions, floating-point precision, and functions without eval()', async () => {
    const result = await executeServerTool<CalculateAndVerifyOutput>('calculate_and_verify', {
      expression: '(128 * 45) + sqrt(144) + 2 ^ 3 ^ 2 + round(0.1 + 0.2, 4)',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.tool).toBe('calculate_and_verify');
    expect(result.executionTimeMs).toBeGreaterThanOrEqual(0);
    // 5760 + 12 + 512 + 0.3 = 6284.3
    expect(result.output.verified).toBe(true);
    expect(result.output.expressionResult?.value).toBe(6284.3);
    expect(result.output.expressionResult?.verificationCheck).toContain('deterministic parity');
  });

  it('computes statistical distributions, Little’s Law latency SLOs, and token/cost budgets', () => {
    const output = calculateAndVerify({
      values: [10, 20, 30, 40, 100],
      latencyProfile: {
        samplesMs: [40, 55, 70, 95, 180, 240],
        rps: 250,
        concurrency: 60,
        targetSloMs: 250,
      },
      tokenBudget: {
        promptTokens: 1_200,
        completionTokens: 400,
        requestsPerDay: 50_000,
        inputCostPerMillionUsd: 2.5,
        outputCostPerMillionUsd: 10.0,
      },
    });

    expect(output.statistics).toMatchObject({
      count: 5,
      sum: 200,
      mean: 40,
      median: 30,
      min: 10,
      max: 100,
    });
    expect(output.statistics?.p95).toBeGreaterThan(output.statistics!.p50);

    expect(output.latencyAnalysis?.withinSlo).toBe(true);
    expect(output.latencyAnalysis?.estimatedConcurrency).toBeGreaterThan(0);
    expect(output.latencyAnalysis?.maxSustainableRps).toBeGreaterThan(0);

    // Per request: (1200/1e6)*2.5 + (400/1e6)*10 = 0.003 + 0.004 = $0.007
    // Daily: 0.007 * 50,000 = $350/day, Monthly: $10,500/month
    expect(output.tokenCostAnalysis).toEqual({
      promptTokens: 1_200,
      completionTokens: 400,
      totalTokensPerRequest: 1_600,
      requestsPerDay: 50_000,
      costPerRequestUsd: 0.007,
      dailyCostUsd: 350,
      monthlyCostUsd: 10_500,
    });
  });

  it('rejects division by zero, negative square roots, and prototype-pollution function names', async () => {
    const divZero = await executeServerTool('calculate_and_verify', { expression: '42 / (5 - 5)' });
    expect(divZero.ok).toBe(false);
    if (!divZero.ok) expect(divZero.error.code).toBe('VALIDATION_ERROR');

    const negSqrt = await executeServerTool('calculate_and_verify', { expression: 'sqrt(-9)' });
    expect(negSqrt.ok).toBe(false);

    const protoAttempt = await executeServerTool('calculate_and_verify', {
      expression: 'constructor(1)',
    });
    expect(protoAttempt.ok).toBe(false);
    if (!protoAttempt.ok) {
      expect(protoAttempt.error.details?.[0]?.message).toContain(
        'Unsupported mathematical function',
      );
    }
  });
});

describe('Server Tool Registry — analyze_code_structure & query_knowledge_index', () => {
  it('extracts symbols, cyclomatic complexity, security risks, and refactored TypeScript', async () => {
    const vulnerableTs = [
      'export function findAccount(db: any, accountId: string, rawPayload: string) {',
      '  const apiKey = "sk-hardcodedSecretKey123456";',
      '  if (!accountId || rawPayload.length === 0) {',
      '    return null;',
      '  }',
      '  const sql = "SELECT * FROM accounts WHERE id = \'" + accountId + "\'";',
      '  try {',
      '    return eval(rawPayload) ?? db.query(sql);',
      '  } catch (err) {}',
      '}',
    ].join('\n');

    const result = await executeServerTool<AnalyzeCodeStructureOutput>('analyze_code_structure', {
      code: vulnerableTs,
      language: 'typescript',
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.output.language).toBe('typescript');
    expect(result.output.symbols).toContainEqual(
      expect.objectContaining({ name: 'findAccount', kind: 'function', exported: true }),
    );
    expect(result.output.metrics.cyclomaticComplexity).toBeGreaterThanOrEqual(4);
    const riskIds = result.output.securityRisks.map((r) => r.id);
    expect(riskIds).toEqual(
      expect.arrayContaining([
        'dynamic-code-execution',
        'sql-injection',
        'hardcoded-secret',
        'unsafe-any-type',
        'silent-exception-swallowing',
      ]),
    );
    expect(result.output.refactoredLanguage).toBe('typescript');
    expect(result.output.refactoredCode).toContain('db: unknown');
    expect(result.output.refactoredCode).toContain('JSON.parse(');
    expect(result.output.refactoredCode).toContain('values: [accountId]');
    expect(result.output.refactoredCode).not.toContain('eval(');
  });

  it('analyzes and refactors vulnerable Python and unbounded SQL queries', () => {
    const pyAnalysis = analyzeCodeStructure({
      code: [
        'def load_customer(cursor, email, config_blob):',
        '    try:',
        '        parsed = eval(config_blob)',
        '        cursor.execute(f"SELECT * FROM customers WHERE email = \'{email}\'")',
        '        return parsed',
        '    except:',
        '        pass',
      ].join('\n'),
    });

    expect(pyAnalysis.language).toBe('python');
    expect(pyAnalysis.refactoredLanguage).toBe('python');
    expect(pyAnalysis.securityRisks.map((r) => r.id)).toEqual(
      expect.arrayContaining([
        'dynamic-code-execution',
        'sql-injection',
        'silent-exception-swallowing',
      ]),
    );
    expect(pyAnalysis.refactoredCode).toContain('ast.literal_eval(');
    expect(pyAnalysis.refactoredCode).toContain('%s');
    expect(pyAnalysis.refactoredCode).toContain('except Exception as exc:');

    const sqlAnalysis = analyzeCodeStructure({
      code: 'DELETE FROM sessions',
    });
    expect(sqlAnalysis.language).toBe('sql');
    expect(sqlAnalysis.securityRisks.map((r) => r.id)).toContain('unbounded-mutation-sql');
    expect(sqlAnalysis.refactoredCode).toContain('WHERE id = $1;');
  });

  it('ranks server-side technical reference entries by relevance score', () => {
    const output: QueryKnowledgeIndexOutput = queryKnowledgeIndex({
      query: 'PostgreSQL B-Tree GIN HNSW indexing and MVCC concurrency',
      limit: 3,
    });

    expect(output.totalIndexed).toBeGreaterThanOrEqual(8);
    expect(output.entries.length).toBeGreaterThan(0);
    expect(output.entries[0]?.id).toBe('postgres-indexing-mvcc');
    expect(output.entries[0]!.relevanceScore).toBeGreaterThanOrEqual(50);
  });
});

describe('Live Intelligence Fetcher (src/server/tools/live-intelligence.ts)', () => {
  it('queries Wikipedia REST summary API with a 3000ms AbortSignal timeout and parses grounded facts', async () => {
    expect(LIVE_INTELLIGENCE_TIMEOUT_MS).toBe(3000);
    expect(extractResearchTopic('What is the Raft consensus algorithm?')).toBe(
      'Raft consensus algorithm',
    );

    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        title: 'Raft (algorithm)',
        description: 'Consensus algorithm for distributed systems',
        extract:
          'Raft achieves consensus via an elected leader that manages replicated log entries across a cluster.',
        content_urls: {
          desktop: {
            page: 'https://en.wikipedia.org/wiki/Raft_(algorithm)',
          },
        },
      }),
    );

    const result = await fetchLiveIntelligence('What is Raft (algorithm)?', {
      fetchImpl: mockFetch,
    });

    expect(mockFetch).toHaveBeenCalledOnce();
    const [calledUrl, calledInit] = mockFetch.mock.calls[0]!;
    expect(String(calledUrl)).toContain('https://en.wikipedia.org/api/rest_v1/page/summary/');
    expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
    expect(result.mode).toBe('live-public-api');
    expect(result.sources[0]).toMatchObject({
      title: 'Raft (algorithm)',
      provider: 'wikipedia-rest',
      url: 'https://en.wikipedia.org/wiki/Raft_(algorithm)',
    });
    expect(result.synthesizedContext).toContain('replicated log entries');
  });

  it('falls back deterministically when network fetch times out or fails', async () => {
    const failingFetch = vi
      .fn<typeof fetch>()
      .mockRejectedValue(
        new DOMException('The operation was aborted due to timeout', 'TimeoutError'),
      );

    const fallback = await fetchLiveIntelligence('Explain the CAP theorem and PACELC trade-offs', {
      fetchImpl: failingFetch,
      timeoutMs: 100,
    });

    expect(failingFetch).toHaveBeenCalledOnce();
    expect(fallback.mode).toBe('offline-fallback');
    expect(fallback.normalizedTopic).toBe('CAP theorem');
    expect(fallback.sources[0]?.provider).toBe('technical-synthesis-fallback');
    expect(fallback.synthesizedContext).toContain('PACELC');
  });
});

describe('GET & POST /api/tools', () => {
  it('lists all registered server tools and schemas via GET /api/tools', async () => {
    const response = getTools();
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      status: string;
      count: number;
      tools: Array<{ name: string; inputSchema: { type: string } }>;
    };
    expect(payload.status).toBe('ok');
    expect(payload.count).toBe(listServerTools().length);
    expect(payload.tools.map((t) => t.name)).toEqual([
      'calculate_and_verify',
      'analyze_code_structure',
      'query_knowledge_index',
      'fetch_live_intelligence',
    ]);
    expect(payload.tools.every((t) => t.inputSchema.type === 'object')).toBe(true);
  });

  it('executes valid tool calls via POST /api/tools and returns 400 on invalid payloads', async () => {
    const validResponse = await postTools(
      new Request('http://localhost/api/tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'calculate_and_verify',
          input: { expression: '256 * 16 + sqrt(81)' },
        }),
      }),
    );
    expect(validResponse.status).toBe(200);
    const validBody = (await validResponse.json()) as {
      ok: boolean;
      tool: string;
      executionTimeMs: number;
      output: CalculateAndVerifyOutput;
    };
    expect(validBody.ok).toBe(true);
    expect(validBody.tool).toBe('calculate_and_verify');
    expect(validBody.executionTimeMs).toBeGreaterThanOrEqual(0);
    expect(validBody.output.expressionResult?.value).toBe(4105);

    // Invalid JSON -> 400
    const badJson = await postTools(
      new Request('http://localhost/api/tools', {
        method: 'POST',
        body: '{not-json',
      }),
    );
    expect(badJson.status).toBe(400);

    // Unknown tool -> 400
    const unknownTool = await postTools(
      new Request('http://localhost/api/tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool: 'drop_database', input: {} }),
      }),
    );
    expect(unknownTool.status).toBe(400);
    await expect(unknownTool.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_TOOL' },
    });

    // Invalid tool input -> 400
    const badInput = await postTools(
      new Request('http://localhost/api/tools', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: 'analyze_code_structure',
          input: { code: '   ', language: 'cobol' },
        }),
      }),
    );
    expect(badInput.status).toBe(400);
    await expect(badInput.json()).resolves.toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR' },
    });
  });
});

describe('Multi-step ReAct Tool Loop in src/lib/ai/engine.ts & POST /api/chat', () => {
  it('runs Reason -> Multi-Tool Call -> Synthesize for math + knowledge prompts and emits tool reasoning SSE steps', async () => {
    // This test is about the ReAct tool loop, not Deep Reasoning. Extended
    // thinking now requires a verified reasoning provider/model, so the
    // deterministic synthesizer path runs the same loop without it, and the
    // loop's reasoning steps are asserted directly.
    const request = {
      messages: [
        {
          role: 'user' as const,
          content:
            'Calculate (1500 + 500) * 12 and estimate monthly token cost for 1500 prompt tokens and 500 completion tokens at 20000 requests/day, plus explain KV-cache latency principles.',
        },
      ],
      modelId: 'kavora-pro' as const,
      extendedThinking: false,
    };
    const react = await runReActLoop(request, { isLiveProvider: false });
    const reasoningSteps = react.reasoningSteps;

    expect(reasoningSteps.some((s) => s.includes('Selected relevant server-side checks'))).toBe(
      true,
    );
    expect(reasoningSteps.some((s) => s.includes('server-side check'))).toBe(true);
    expect(reasoningSteps.some((s) => s.includes('verified server-side observation'))).toBe(true);
    expect(
      reasoningSteps.some((s) => /calculate_and_verify|query_knowledge_index|ReAct/.test(s)),
    ).toBe(false);

    const response = await postChat(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': 'react-multi-tool-client',
        },
        body: JSON.stringify(request),
      }),
    );

    expect(response.status).toBe(200);
    const events = await readSseEvents(response);

    const text = events
      .filter((e) => e.type === 'delta')
      .map((e) => String(e.content))
      .join('');
    expect(text).toContain('24,000');
    expect(text).toContain('Token & Cost Forecast');
    expect(text).toContain('KV-cache');
    expect(events.at(-1)).toEqual({ type: 'done' });
  });

  it('invokes analyze_code_structure in ReAct loop and emits refactored production code as an SSE artifact', async () => {
    const response = await postChat(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': 'react-code-audit-client',
        },
        body: JSON.stringify({
          messages: [
            {
              role: 'user',
              content:
                'Audit the security risks and refactor this code:\n```ts\nfunction runUnsafe(db: any, id: string) {\n  return eval("SELECT * FROM items WHERE id = " + id);\n}\n```',
            },
          ],
          modelId: 'kavora-pro',
          extendedThinking: false,
        }),
      }),
    );

    const events = await readSseEvents(response);

    const artifactEvents = events.filter((e) => e.type === 'artifact');
    expect(artifactEvents.length).toBeGreaterThanOrEqual(1);
    const artifact = artifactEvents[0]?.artifact as { language: string; code: string };
    expect(artifact.language).toBe('typescript');
    expect(artifact.code).toContain('export function runUnsafe(db: unknown');
    expect(artifact.code).not.toContain('eval(');
  });

  it('grounds research prompts via fetch_live_intelligence in createChatStream and runReActLoop', async () => {
    const wikiMock = vi.fn<typeof fetch>().mockResolvedValue(
      Response.json({
        title: 'WebAssembly',
        description: 'Binary instruction format',
        extract:
          'WebAssembly defines a portable binary-code format and a corresponding text format for executable programs.',
        content_urls: {
          desktop: { page: 'https://en.wikipedia.org/wiki/WebAssembly' },
        },
      }),
    );

    const request = {
      messages: [
        { role: 'user' as const, content: 'What is WebAssembly and how is it sandboxed?' },
      ],
      modelId: 'kavora' as const,
      extendedThinking: false,
    };
    const react = await runReActLoop(request, {
      isLiveProvider: false,
      allowLiveIntelligence: true,
      fetchImpl: wikiMock,
    });
    expect(react.reasoningSteps.some((s) => s.includes('Completed a server-side check'))).toBe(
      true,
    );
    expect(react.traces.map((trace) => trace.tool)).toContain('fetch_live_intelligence');
    // The mock served the live Wikipedia payload above, so grounding came from it.
    expect(react.evidence?.sources?.length ?? 0).toBeGreaterThan(0);
    expect(wikiMock).toHaveBeenCalled();

    // The synthesizer keeps the network-free ReAct pass: the engine only makes
    // live lookups for the built-in live lane (`allowLiveIntelligence`), so the
    // grounded answer here is built from the offline curated reference instead.
    // That reference must still mention the same concept the question asked
    // about, so no unverified claim is invented.
    const stream = createChatStream(request, { fetchImpl: wikiMock });

    const events = await readSseEvents(stream);

    const text = events
      .filter((e) => e.type === 'delta')
      .map((e) => String(e.content))
      .join('');
    expect(text).toContain('WebAssembly');
    // The synthesizer path adds no outbound lookup of its own: the two calls
    // above are the explicit one and the engine's network-free ReAct pass.
    expect(wikiMock).toHaveBeenCalledTimes(2);
  });

  it('enriches live BYOK provider system prompts with deterministic server tool observations without extra fetch calls', async () => {
    const fakeApiKey = 'sk-live-react-provider-key';
    const upstreamFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Grounded answer: 4,096.' } }] })}\n\ndata: [DONE]\n\n`,
        ),
      );
    vi.stubGlobal('fetch', upstreamFetch);

    const reactCheck = await runReActLoop(
      {
        messages: [{ role: 'user', content: 'Calculate 64 * 64 for capacity sizing.' }],
        modelId: 'kavora',
        extendedThinking: false,
      },
      { isLiveProvider: true },
    );
    expect(reactCheck.traces.map((t) => t.tool)).toEqual(['calculate_and_verify']);
    expect(reactCheck.groundingBlock).toContain('4096');

    const response = await postChat(
      new Request('http://localhost/api/chat', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-forwarded-for': 'live-react-client',
          'x-kavora-provider': 'openai',
          'x-kavora-api-key': fakeApiKey,
        },
        body: JSON.stringify({
          messages: [{ role: 'user', content: 'Calculate 64 * 64 for capacity sizing.' }],
          extendedThinking: false,
        }),
      }),
    );

    const events = await readSseEvents(response);
    // Upstream provider fetch was called strictly once (no competing public API fetch).
    expect(upstreamFetch).toHaveBeenCalledOnce();
    const [, init] = upstreamFetch.mock.calls[0]!;
    const sentPayload = JSON.parse(String(init?.body)) as {
      messages: Array<{ role: string; content: string }>;
    };
    expect(sentPayload.messages[0]?.role).toBe('system');
    expect(sentPayload.messages[0]?.content).toContain('calculate_and_verify');
    expect(sentPayload.messages[0]?.content).toContain('4096');

    // Tool observations are grounded into the system prompt even though the
    // turn is not a reasoning turn (reasoning SSE steps are Deep Reasoning only).
    expect(sentPayload.messages[0]?.content).toContain('Verified server-side tool observations');
    expect(events.some((e) => e.type === 'reasoning')).toBe(false);
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'meta',
        usage: expect.objectContaining({ mode: 'live' }),
      }),
    );
    expect(JSON.stringify(events)).not.toContain(fakeApiKey);
  });
});
