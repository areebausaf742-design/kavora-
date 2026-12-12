// @vitest-environment jsdom
import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeepResearchPanel } from '@/components/chat/DeepResearch';
import { useWorkspace } from '@/hooks/use-workspace';
import { RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE } from '@/types/deep-research';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('deep research panel — honest brief states', () => {
  it('renders an incomplete brief with a warning instead of a completed label', () => {
    render(
      <DeepResearchPanel
        research={{
          status: 'partial',
          synthesisIncomplete: true,
          sourcesRead: 3,
          searchesUsed: 5,
          sources: [
            {
              title: 'Alpha',
              url: 'https://alpha-source.com/a',
              domain: 'alpha-source.com',
              snippet: '',
            },
          ],
        }}
        busy={false}
        onBanDomain={vi.fn()}
        onAddHint={vi.fn()}
        onSkipBranch={vi.fn()}
        onStopEarly={vi.fn()}
      />,
    );
    expect(screen.getByTestId('deep-research-partial')).toHaveTextContent(
      RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE,
    );
    expect(screen.queryByText('Research complete')).not.toBeInTheDocument();
    expect(screen.queryByTestId('deep-research-summary')).not.toBeInTheDocument();
  });

  it('shows the coded failure detail while keeping the sources visible', () => {
    render(
      <DeepResearchPanel
        research={{
          status: 'error',
          error: { code: 'no_usable_sources', message: 'Deep research found no readable sources.' },
          sourcesRead: 0,
          searchesUsed: 4,
          sources: [],
        }}
        busy={false}
        onBanDomain={vi.fn()}
        onAddHint={vi.fn()}
        onSkipBranch={vi.fn()}
        onStopEarly={vi.fn()}
      />,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Deep research found no readable sources.');
    expect(alert).toHaveTextContent('4 searches');
  });

  it('keeps pages already read when synthesis ends with an SSE error', async () => {
    const source = {
      citationIndex: 1,
      hop: 1,
      url: 'https://alpha-source.com/report',
      domain: 'alpha-source.com',
      title: 'Alpha field report',
      ok: true,
      chars: 420,
      retrievedAt: '2026-11-30T12:00:00.000Z',
    };
    const events = [
      {
        type: 'plan',
        runId: 'run-client-error-0001',
        query: 'container homes durability research',
        hops: 3,
        subQueries: [{ id: 'sq-evidence', question: 'durability measurements' }],
      },
      { type: 'source_read', ...source },
      {
        type: 'error',
        code: 'synthesis_provider_unavailable',
        message: 'Research synthesis unavailable — showing raw sources',
      },
    ];
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
            headers: { 'Content-Type': 'text/event-stream' },
          }),
      ),
    );
    const { result } = renderHook(() => useWorkspace({ transport: 'sse', sync: false }));
    await waitFor(() => expect(result.current.ready).toBe(true));

    act(() => {
      expect(
        result.current.send('Research container home durability', false, false, undefined, true),
      ).toBe(true);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    const threadId = result.current.state.activeId!;
    const assistant = result.current.state.conversations[threadId]?.at(-1);
    expect(assistant?.research?.status).toBe('error');
    expect(assistant?.research?.sources).toEqual([
      {
        title: source.title,
        url: source.url,
        domain: source.domain,
        snippet: '',
      },
    ]);
  });
});

describe('deep research panel — recovery actions', () => {
  it('offers a retry action for a transient timeout', () => {
    const onRetry = vi.fn();
    render(
      <DeepResearchPanel
        research={{
          status: 'error',
          error: { code: 'timeout', message: 'Deep research took too long to respond.' },
          sourcesRead: 0,
          searchesUsed: 0,
          sources: [],
        }}
        busy={false}
        onBanDomain={vi.fn()}
        onAddHint={vi.fn()}
        onSkipBranch={vi.fn()}
        onStopEarly={vi.fn()}
        onRetry={onRetry}
      />,
    );
    const retry = screen.getByRole('button', { name: /try again/i });
    retry.click();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('distinguishes domains still being read from completed reads', () => {
    render(
      <DeepResearchPanel
        research={{
          status: 'running',
          startedAt: new Date().toISOString(),
          domains: [
            { domain: 'reading.example', status: 'reading' },
            { domain: 'done.example', status: 'read' },
          ],
        }}
        busy
        onBanDomain={vi.fn()}
        onAddHint={vi.fn()}
        onSkipBranch={vi.fn()}
        onStopEarly={vi.fn()}
      />,
    );
    expect(screen.getAllByLabelText('Read')).toHaveLength(1);
    expect(screen.getByLabelText('Reading')).toBeInTheDocument();
  });

  it('shows elapsed time while a run is in flight', () => {
    render(
      <DeepResearchPanel
        research={{
          status: 'planning',
          startedAt: new Date(Date.now() - 5_000).toISOString(),
        }}
        busy
        onBanDomain={vi.fn()}
        onAddHint={vi.fn()}
        onSkipBranch={vi.fn()}
        onStopEarly={vi.fn()}
      />,
    );
    expect(screen.getByText(/^\d+s$/)).toBeInTheDocument();
  });
});
