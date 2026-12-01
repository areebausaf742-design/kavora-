// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DeepResearchPanel } from '@/components/chat/DeepResearch';
import { RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE } from '@/types/deep-research';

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
            { title: 'Alpha', url: 'https://alpha-source.com/a', domain: 'alpha-source.com', snippet: '' },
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
});

