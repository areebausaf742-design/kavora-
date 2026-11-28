import { act, fireEvent, render, screen } from '@testing-library/react';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FollowUpChips } from '@/components/chat/FollowUpChips';
import {
  createStreamFrameBatcher,
  generateSmartFollowUps,
  VISUAL_STARTER_PROMPTS,
} from '@/lib/ai/follow-ups';

describe('smart follow-ups and smooth stream batching', () => {
  it('creates visual, comparison, deep-dive, and practical Jupiter follow-ups', () => {
    const suggestions = generateSmartFollowUps(
      'What is Jupiter?',
      'Jupiter is a gas giant with the Great Red Spot and many moons, including Europa and Io.',
    );

    expect(suggestions).toHaveLength(4);
    expect(suggestions.map(({ category }) => category)).toEqual([
      'visual',
      'compare',
      'deep-dive',
      'practical',
    ]);
    expect(suggestions[0]?.prompt).toMatch(/Great Red Spot.*Europa, Io/i);
    expect(suggestions[0]?.color).toBe('amber');
    expect(suggestions[1]?.prompt).toMatch(/Jupiter.*Saturn.*table/i);
    expect(suggestions[2]?.prompt).toMatch(/spacecraft missions.*Jupiter/i);
  });

  it('uses the exchange context to create useful coding and research follow-ups', () => {
    const codingSuggestions = generateSmartFollowUps(
      'How can I optimize this TypeScript function for searching a large array?',
      'A binary search cuts the work to O(log n). Here is a TypeScript implementation with bounds checks.',
    );

    expect(codingSuggestions).toHaveLength(4);
    expect(codingSuggestions.find(({ category }) => category === 'compare')?.prompt).toMatch(
      /runtime.*maintainability/i,
    );
    expect(codingSuggestions.find(({ category }) => category === 'deep-dive')?.prompt).toMatch(
      /edge cases.*complexity/i,
    );
    expect(codingSuggestions.find(({ category }) => category === 'practical')?.prompt).toMatch(
      /runnable TypeScript example/i,
    );

    const researchSuggestions = generateSmartFollowUps(
      'What does recent research say about CRISPR gene editing?',
      'Recent studies examine delivery methods, clinical safety, and long-term outcomes.',
    );

    expect(researchSuggestions).toHaveLength(4);
    expect(researchSuggestions.find(({ category }) => category === 'compare')?.prompt).toMatch(
      /studies on .*CRISPR.*method, results, and limitations/i,
    );
    expect(researchSuggestions.find(({ category }) => category === 'deep-dive')?.prompt).toMatch(
      /evidence.*open questions/i,
    );
  });

  it('coalesces rapid stream chunks into one 16ms batch and supports an immediate final flush', () => {
    vi.useFakeTimers();
    const onFlush = vi.fn<(accumulated: string) => void>();
    const batcher = createStreamFrameBatcher(onFlush);

    batcher.push('The ');
    batcher('answer ');
    batcher.push('is ready.');

    expect(onFlush).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(15);
    });
    expect(onFlush).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush).toHaveBeenLastCalledWith('The answer is ready.');

    batcher.push('Final');
    batcher.flush();
    expect(onFlush).toHaveBeenCalledTimes(2);
    expect(onFlush).toHaveBeenLastCalledWith('Final');
    vi.useRealTimers();
  });

  it('renders accessible follow-up pills and starter cards that send their prompt on click', () => {
    const suggestions = generateSmartFollowUps('What is Jupiter?', 'A gas giant planet.');
    const onSelect = vi.fn();
    const starter = VISUAL_STARTER_PROMPTS[0]!;

    const { container } = render(
      createElement(FollowUpChips, {
        suggestions,
        starterPrompts: [starter],
        onSelect,
      }),
    );

    const visualList = container.querySelector('[data-testid="follow-up-chip-list"]');
    expect(visualList).toHaveClass('flex', 'flex-wrap', 'gap-2');

    const compareChip = screen.getByRole('button', { name: /Ask: Compare Jupiter vs\. Saturn/i });
    expect(compareChip).toHaveAttribute('data-category', 'compare');
    fireEvent.click(compareChip);
    expect(onSelect).toHaveBeenCalledWith('Compare Jupiter vs. Saturn in a detailed table');

    const starterCard = screen.getByRole('button', { name: 'Start: Explore the Solar System' });
    fireEvent.click(starterCard);
    expect(onSelect).toHaveBeenLastCalledWith(starter.prompt);
    expect(starterCard).toHaveAccessibleDescription(starter.prompt);
  });
});
