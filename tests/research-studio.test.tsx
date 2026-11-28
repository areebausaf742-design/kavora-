import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/research/route';
import { ResearchStudio } from '@/features/research/ResearchStudio';
import {
  decomposeResearchQuery,
  indexCitations,
  synthesizeResearch,
  type ResearchRequest,
} from '@/features/research/research-engine';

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

describe('ResearchStudio', () => {
  it('attaches a source, runs a research brief, and exposes interactive citations', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, options: RequestInit) => {
      const requestBody = JSON.parse(String(options.body)) as ResearchRequest;
      return {
        ok: true,
        json: async () => synthesizeResearch(requestBody),
      };
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<ResearchStudio />);
    expect(
      screen.getByRole('heading', { name: 'Deep Research & Citation Synthesis Studio' }),
    ).toBeInTheDocument();
    for (const label of ['Workspace', 'Providers', 'Arena', 'Prompts', 'Memory', 'Workflows', 'Analytics', 'Artifacts']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Add sources' }));
    fireEvent.change(screen.getByLabelText('Source title'), {
      target: { value: 'Platform architecture review' },
    });
    fireEvent.change(screen.getByLabelText('Reference URL optional'), {
      target: { value: 'https://docs.example.org/platform-architecture' },
    });
    fireEvent.change(screen.getByLabelText('Excerpt or document text'), {
      target: {
        value:
          'The review recommends explicit domain boundaries and measuring scaling needs before service extraction.',
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Attach reference' }));
    expect(screen.getAllByText('1 reference attached')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));

    fireEvent.change(screen.getByLabelText('Research question'), {
      target: { value: 'Evaluate modular architecture choices for an early-stage SaaS platform.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Fast Scan/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Run research' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/research', expect.objectContaining({ method: 'POST' })));
    expect(await screen.findByRole('heading', { name: /Research brief:/ })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Evidence base' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Architecture & strategic recommendations' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Verified sources and evidence' })).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Open citation 1:/ }).length).toBeGreaterThan(0);

    const citation = screen.getAllByRole('link', { name: /Open citation 1:/ })[0]!;
    fireEvent.click(citation);
    expect(document.getElementById('source-1')).toHaveAttribute('aria-current', 'true');

    const submitted = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as ResearchRequest;
    expect(submitted.depth).toBe('fast');
    expect(submitted.sources).toHaveLength(1);
    expect(submitted.sources?.[0]?.title).toBe('Platform architecture review');
  });
});
