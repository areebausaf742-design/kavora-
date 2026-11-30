import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeepResearchPanel } from '@/components/chat/DeepResearch';
import {
  RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE,
  runDeepResearch,
  type DeepResearchComplete,
} from '@/server/research/deep-research-engine';
import type { DeepResearchEvent, ResearchState } from '@/types/deep-research';

beforeEach(() => {
  vi.stubEnv('TAVILY_SEARCH_API_KEY', 'tvly-test-key-9999');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const PUBLIC_LOOKUP = async () => ['93.184.216.34'];
const NOW = () => Date.parse('2026-11-30T12:00:00.000Z');
const QUERY = 'container homes durability in coastal regions';

const ALPHA_TEXT =
  'Alpha Systems field review of container homes in coastal regions. ' +
  'After nine years of oceanfront exposure, galvanized containers retained 94 percent structural integrity. ' +
  'Corrosion was concentrated at cut edges and welds, which required sealed treatment at install.';
const BETA_TEXT =
  'Beta Lab retest challenges the container-home durability story. ' +
  'Their 2026 chamber study measured section loss in salt-spray conditions after five simulated years. ' +
  'The authors recommend rejecting units without certified coating documentation for coastal projects.';

function tavilyResponse(query: string): Response {
  const results = [
    {
      title: 'Alpha Systems field review',
      url: 'https://alpha-source.com/field-review',
      content: 'Field data on coastal containers.',
      raw_content: ALPHA_TEXT,
    },
    {
      title: 'Beta Lab retest',
      url: 'https://beta-lab.org/retest',
      content: 'Independent retest challenges the field review.',
      raw_content: BETA_TEXT,
    },
  ];
  return new Response(JSON.stringify({ query, results }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function collectEvents(): { events: DeepResearchEvent[]; emit: (event: DeepResearchEvent) => void } {
  const events: DeepResearchEvent[] = [];
  return { events, emit: (event) => events.push(event) };
}

describe('deep research synthesis failure', () => {
  it('surfaces a provider failure, keeps raw sources, and renders the accessible error state', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.tavily.com/search') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
        return tavilyResponse(body.query ?? '');
      }
      // Direct page reads fail; the engine must fall back to Tavily's raw_content.
      return new Response('unavailable', { status: 503 });
    });

    // The synthesis provider throws before completing any brief.
    const failingCompleter: DeepResearchComplete = async () => {
      throw new Error('provider rejected the synthesis request');
    };

    const { events, emit } = collectEvents();
    const result = await runDeepResearch({
      runId: 'run-synthesis-failure-01',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: failingCompleter,
      emit,
    });

    // Failure is not swallowed: no successful completion event is emitted.
    expect(events.some((event) => event.type === 'complete')).toBe(false);
    const errorEvent = events.find((event) => event.type === 'error');
    expect(errorEvent).toBeDefined();
    if (errorEvent?.type !== 'error') throw new Error('expected an SSE error event');
    expect(errorEvent.message).toBe(RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE);
    expect(result.status).toBe('error');
    expect(result.error?.message).toBe(RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE);
    expect(result.markdown).not.toContain('Deep Research Brief');

    // Raw sources were fetched and preserved through the failure.
    expect(result.sources.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === 'source_read' && event.ok)).toBe(true);

    const research: ResearchState = {
      status: result.status,
      error: result.error,
      sources: result.sources,
      sourcesRead: result.sourcesRead,
      searchesUsed: result.searchesUsed,
      domains: result.sources.map((source, index) => ({
        domain: source.domain,
        title: source.title,
        citationIndex: index + 1,
        status: 'read' as const,
      })),
    };

    render(
      <DeepResearchPanel
        research={research}
        busy={false}
        onBanDomain={vi.fn()}
        onAddHint={vi.fn()}
        onSkipBranch={vi.fn()}
        onStopEarly={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE);
    expect(screen.queryByText('Research complete')).not.toBeInTheDocument();

    const firstSource = result.sources[0]!;
    const link = screen.getByRole('link', { name: new RegExp(firstSource.title, 'i') });
    expect(link).toHaveAttribute('href', firstSource.url);
    expect(screen.getAllByText(firstSource.domain).length).toBeGreaterThan(0);
    expect(screen.getByText(new RegExp(`${result.sourcesRead} sources read`))).toBeInTheDocument();
  }, 15_000);
});
