import { act, fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FollowUpChips } from '@/components/chat/FollowUpChips';
import {
  createStreamFrameBatcher,
  generateSmartFollowUps,
  VISUAL_STARTER_PROMPTS,
} from '@/lib/ai/follow-ups';

/** Matches any Unicode pictographic emoji (and its text/VS16 variants). */
const EMOJI_PATTERN = /[\p{Emoji_Presentation}\p{Extended_Pictographic}\u{FE0F}]/u;
/** Forbidden cartoon gradient hues — the palette is architectural instead. */
const FORBIDDEN_COLOR_PATTERN = /\b(?:purple|violet|fuchsia|indigo)\b|#[\da-f]{3,8}\b/i;

const FOLLOW_UP_SOURCES = [
  'src/lib/ai/follow-ups.ts',
  'src/components/chat/FollowUpChips.tsx',
] as const;

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), 'utf8');
}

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
    // Markers are lucide vector icon identifiers, never Unicode emojis.
    expect(suggestions.map(({ icon }) => icon)).toEqual([
      'image',
      'compare',
      'compass',
      'layers',
    ]);
    for (const suggestion of suggestions) {
      expect(EMOJI_PATTERN.test(suggestion.prompt)).toBe(false);
      expect(EMOJI_PATTERN.test(suggestion.icon ?? '')).toBe(false);
    }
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

describe('high-craft visual contract (no emojis, no purple)', () => {
  it('exposes only vector icon identifiers and cobalt blue on the starters', () => {
    expect(VISUAL_STARTER_PROMPTS).toHaveLength(5);
    expect(VISUAL_STARTER_PROMPTS.map(({ icon }) => icon)).toEqual([
      'orbit',
      'dna',
      'scroll',
      'globe',
      'binary',
    ]);
    // Compare uses refined cobalt blue instead of violet.
    expect(VISUAL_STARTER_PROMPTS.find(({ domain }) => domain === 'coding')?.color).toBe(
      'blue',
    );
    for (const starter of VISUAL_STARTER_PROMPTS) {
      expect(EMOJI_PATTERN.test(starter.icon)).toBe(false);
      expect(EMOJI_PATTERN.test(starter.label)).toBe(false);
      expect(EMOJI_PATTERN.test(starter.prompt)).toBe(false);
    }
  });

  it('renders follow-up pills and starter cards with zero Unicode emojis', () => {
    const suggestions = generateSmartFollowUps('What is Jupiter?', 'A gas giant planet.');
    const { container } = render(
      createElement(FollowUpChips, {
        suggestions,
        starterPrompts: VISUAL_STARTER_PROMPTS,
        onSelect: vi.fn(),
      }),
    );

    expect(EMOJI_PATTERN.test(container.textContent ?? '')).toBe(false);
    // Every marker is a crisp lucide SVG glyph rather than a pictograph.
    expect(container.querySelectorAll('svg.lucide').length).toBeGreaterThanOrEqual(
      suggestions.length + VISUAL_STARTER_PROMPTS.length,
    );
    expect(container.querySelector('svg.lucide-image')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-git-compare')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-orbit')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-arrow-up-right')).toBeInTheDocument();
  });

  it('keeps every rendered class and the sources free of purple/violet/fuchsia/indigo', () => {
    const suggestions = generateSmartFollowUps('What is Jupiter?', 'A gas giant planet.');
    const { container } = render(
      createElement(FollowUpChips, {
        suggestions,
        starterPrompts: VISUAL_STARTER_PROMPTS,
        onSelect: vi.fn(),
      }),
    );

    for (const element of Array.from(container.querySelectorAll<HTMLElement>('*'))) {
      expect(FORBIDDEN_COLOR_PATTERN.test(element.className), element.className).toBe(false);
    }
    for (const file of FOLLOW_UP_SOURCES) {
      expect(FORBIDDEN_COLOR_PATTERN.test(readSource(file)), file).toBe(false);
    }
  });
});
