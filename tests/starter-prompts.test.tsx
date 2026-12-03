import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StarterPrompts, STARTER_PROMPTS } from '@/components/chat/StarterPrompts';

describe('authored starter prompts', () => {
  it('offers four distinct, fully authored workflows', () => {
    expect(STARTER_PROMPTS).toHaveLength(4);
    expect(new Set(STARTER_PROMPTS.map((starter) => starter.prompt)).size).toBe(4);
    for (const starter of STARTER_PROMPTS) {
      expect(starter.title.length).toBeGreaterThan(12);
      expect(starter.description.length).toBeGreaterThan(30);
      expect(starter.prompt.length).toBeGreaterThan(100);
    }
  });

  it('launches the selected prompt with its intended research or reasoning mode', () => {
    const onSelect = vi.fn();
    render(createElement(StarterPrompts, { onSelect }));

    const buttons = screen.getAllByRole('button');
    expect(buttons).toHaveLength(STARTER_PROMPTS.length);
    buttons.forEach((button) => fireEvent.click(button));

    expect(onSelect.mock.calls.map(([starter]) => starter)).toEqual(STARTER_PROMPTS);
    expect(STARTER_PROMPTS[0]).toMatchObject({ deepResearch: true });
    expect(STARTER_PROMPTS[0].webSearch).toBeFalsy();
    for (const starter of STARTER_PROMPTS.slice(1)) {
      expect(starter).toMatchObject({ extended: true });
      expect(starter.deepResearch).toBeFalsy();
      expect(starter.webSearch).toBeFalsy();
    }
  });

  it('keeps the prompt in the accessible name and disables every action while busy', () => {
    const onSelect = vi.fn();
    render(createElement(StarterPrompts, { onSelect, disabled: true }));

    for (const starter of STARTER_PROMPTS) {
      const button = screen.getByRole('button', { name: starter.prompt });
      expect(button).toBeDisabled();
      fireEvent.click(button);
    }
    expect(onSelect).not.toHaveBeenCalled();
  });
});
