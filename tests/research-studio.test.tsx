import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/research/route';
import { decomposeResearchQuery, indexCitations } from '@/features/research/research-engine';

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('research planning and citations', () => {
  it('decomposes a technical or market brief into four focused research questions', () => {
    const technical = decomposeResearchQuery(
      'Should an early-stage SaaS platform split its application into services?',
    );
    const market = decomposeResearchQuery(
      'Assess customer demand, pricing, and competitors in the workflow automation market.',
    );

    expect(technical).toHaveLength(4);
    expect(technical.map((item) => item.id)).toEqual([
      'scope',
      'architecture',
      'tradeoffs',
      'validation',
    ]);
    expect(technical[1]?.question).toMatch(/components, data boundaries/i);
    expect(market).toHaveLength(4);
    expect(market[1]?.label).toBe('Competitive landscape');
    expect(market[3]?.question).toMatch(/customer experiments/i);
  });

  it('indexes citations in source order with stable numbered markers', () => {
    const indexed = indexCitations([{ title: 'First source' }, { title: 'Second source' }]);

    expect(indexed.map((item) => item.index)).toEqual([1, 2]);
    expect(indexed.map((item) => item.marker)).toEqual(['[1]', '[2]']);
    expect(indexed[0]?.source.title).toBe('First source');
  });
});

describe('POST /api/research', () => {
  it('returns a decomposed, cited brief with token and latency metrics', async () => {
    const request = new Request('http://localhost/api/research', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: 'Compare a modular monolith with microservices for an early-stage product.',
        depth: 'deep',
        sources: [
          {
            title: 'Platform architecture review',
            content:
              'The review recommends starting with explicit domain boundaries and measuring independent scaling needs before splitting runtime services.',
            url: 'https://docs.example.org/platform-architecture',
          },
          {
            title: 'Operations study',
            content:
              'The 2025 study reports that deployment independence matters most when teams own separate domains and have reliable observability.',
          },
        ],
      }),
    });

    const response = await POST(request);
    const payload = (await response.json()) as {
      subQueries: Array<{ id: string }>;
      sources: Array<{ citationIndex: number; citationMarker: string; credibilityScore: number }>;
      report: { markdown: string; keyFindings: Array<{ detail: string }> };
      reportMarkdown: string;
      metrics: { inputTokens: number; outputTokens: number; totalTokens: number; latencyMs: number };
    };

    expect(response.status).toBe(200);
    expect(payload.subQueries).toHaveLength(4);
    expect(payload.sources).toHaveLength(2);
    expect(payload.sources[0]).toMatchObject({ citationIndex: 1, citationMarker: '[1]' });
    expect(payload.sources[0]?.credibilityScore).toBeGreaterThan(0);
    expect(payload.report.markdown).toContain('[1]');
    expect(payload.reportMarkdown).toBe(payload.report.markdown);
    expect(payload.report.keyFindings.length).toBeGreaterThan(0);
    expect(payload.metrics.inputTokens).toBeGreaterThan(0);
    expect(payload.metrics.outputTokens).toBeGreaterThan(0);
    expect(payload.metrics.totalTokens).toBe(
      payload.metrics.inputTokens + payload.metrics.outputTokens,
    );
    expect(payload.metrics.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns a 400 response when the query or depth is invalid', async () => {
    const request = new Request('http://localhost/api/research', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: '   ', depth: 'exhaustive' }),
    });

    const response = await POST(request);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: 'Invalid research request.' });
  });
});
