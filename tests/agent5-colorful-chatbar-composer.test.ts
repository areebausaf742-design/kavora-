import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi, type Mock } from 'vitest';
import { ComposerDock } from '@/components/chat/ComposerDock';
import {
  ComposerColorToolbar,
  FAST_MODE_SUFFIX,
  getComposerGlow,
  QUICK_VISUAL_STARTERS,
  VISUAL_EXPLAIN_SUFFIX,
  enhancePrompt,
  type ComposerColorMode,
  type QuickVisualStarter,
} from '@/components/chat/ComposerColorToolbar';

const JUPITER_ENHANCED =
  'Explain what Jupiter is in detail with verified photos, key planetary facts in a table, atmosphere/moons breakdown, and easy-to-understand analogies.';

function renderToolbar(overrides: Partial<{
  mode: ComposerColorMode;
  draft: string;
  isEnhanced: boolean;
  disabled: boolean;
  canWebSearch: boolean;
  onModeChange: Mock;
  onEnhance: Mock;
  onUndoEnhance: Mock;
  onSelectStarter: Mock;
}> = {}) {
  const onModeChange = overrides.onModeChange ?? vi.fn();
  const onEnhance = overrides.onEnhance ?? vi.fn();
  const onUndoEnhance = overrides.onUndoEnhance ?? vi.fn();
  const onSelectStarter = overrides.onSelectStarter ?? vi.fn();
  render(
    createElement(ComposerColorToolbar, {
      mode: overrides.mode ?? 'chat',
      onModeChange,
      draft: overrides.draft ?? '',
      isEnhanced: overrides.isEnhanced ?? false,
      onEnhance,
      onUndoEnhance,
      onSelectStarter,
      disabled: overrides.disabled ?? false,
      canWebSearch: overrides.canWebSearch ?? true,
    }),
  );
  return { onModeChange, onEnhance, onUndoEnhance, onSelectStarter };
}

function renderDock(overrides: {
  streaming?: boolean;
  extended?: boolean;
  webSearch?: boolean;
  onSend?: Mock;
  onExtendedChange?: Mock;
  onWebSearchChange?: Mock;
} = {}) {
  const onSend = overrides.onSend ?? vi.fn(() => true);
  const onExtendedChange = overrides.onExtendedChange ?? vi.fn();
  const onWebSearchChange = overrides.onWebSearchChange ?? vi.fn();
  const utils = render(
    createElement(ComposerDock, {
      streaming: overrides.streaming ?? false,
      onSend,
      onStop: vi.fn(),
      extended: overrides.extended ?? false,
      onExtendedChange,
      webSearch: overrides.webSearch ?? false,
      onWebSearchChange,
    }),
  );
  return { ...utils, onSend, onExtendedChange, onWebSearchChange };
}

describe('enhancePrompt transformation', () => {
  it('upgrades "what is jupiter" into the rich structured prompt', () => {
    expect(enhancePrompt('what is jupiter')).toBe(JUPITER_ENHANCED);
  });

  it('handles casing and trailing question marks for Jupiter', () => {
    expect(enhancePrompt('What is Jupiter?')).toBe(JUPITER_ENHANCED);
    expect(enhancePrompt('what is jupiter?')).toBe(JUPITER_ENHANCED);
    expect(enhancePrompt('  what is jupiter  ')).toBe(JUPITER_ENHANCED);
    expect(enhancePrompt('jupiter')).toBe(JUPITER_ENHANCED);
  });

  it('enhances generic "what is X" questions with photos and a table', () => {
    const enhanced = enhancePrompt('what is mars');
    expect(enhanced).toContain('Explain what Mars is in detail');
    expect(enhanced).toContain('verified photos');
    expect(enhanced).toContain('table');
    expect(enhanced.length).toBeGreaterThan('what is mars'.length);
  });

  it('enhances "how do X work" questions with a step-by-step breakdown', () => {
    const enhanced = enhancePrompt('how do black holes work');
    expect(enhanced).toContain('step-by-step breakdown');
    expect(enhanced).toContain('verified visuals');
  });

  it('enhances compare requests with a side-by-side table', () => {
    const enhanced = enhancePrompt('compare top AI models');
    expect(enhanced).toContain('side-by-side table');
    expect(enhanced).toContain('pros and cons');
  });

  it('returns empty or whitespace drafts unchanged', () => {
    expect(enhancePrompt('')).toBe('');
    expect(enhancePrompt('   ')).toBe('   ');
  });

  it('is idempotent so Enhance can never double-enhance', () => {
    const once = enhancePrompt('what is jupiter');
    expect(enhancePrompt(once)).toBe(once);
  });
});

describe('getComposerGlow color coding', () => {
  it('returns a distinct glow for every mode', () => {
    const glows: Record<ComposerColorMode, string> = {
      chat: getComposerGlow('chat').borderColor as string,
      visual: getComposerGlow('visual').borderColor as string,
      web: getComposerGlow('web').borderColor as string,
      deep: getComposerGlow('deep').borderColor as string,
      fast: getComposerGlow('fast').borderColor as string,
    };
    expect(new Set(Object.values(glows)).size).toBe(5);
    // Cyan chat, emerald web, amber visual, violet deep, sky fast.
    expect(glows.chat).toContain('34, 211, 238');
    expect(glows.web).toContain('52, 211, 153');
    expect(glows.visual).toContain('245, 158, 11');
    expect(glows.deep).toContain('167, 139, 250');
    expect(glows.fast).toContain('56, 189, 248');
  });

  it('always includes a ring shadow for the chatbar accent', () => {
    for (const mode of ['chat', 'visual', 'web', 'deep', 'fast'] as const) {
      // Ring uses the --space-1 design token (1px) instead of a raw value.
      expect(getComposerGlow(mode).boxShadow as string).toContain('var(--space-1)');
      expect(getComposerGlow(mode).boxShadow as string).toContain('var(--space-8)');
    }
  });
});

describe('ComposerColorToolbar rendering', () => {
  it('renders all four colorful mode pills with icons and labels', () => {
    renderToolbar();
    expect(screen.getByTestId('composer-color-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('mode-pill-visual')).toHaveTextContent('Visual Explain');
    expect(screen.getByTestId('mode-pill-web')).toHaveTextContent('Live Web Search');
    expect(screen.getByTestId('mode-pill-deep')).toHaveTextContent('Deep Reasoning');
    expect(screen.getByTestId('mode-pill-fast')).toHaveTextContent('Fast');
    expect(screen.getByTestId('mode-pill-visual')).toHaveTextContent('📸');
    expect(screen.getByTestId('mode-pill-web')).toHaveTextContent('🌐');
    expect(screen.getByTestId('mode-pill-deep')).toHaveTextContent('🧠');
    expect(screen.getByTestId('mode-pill-fast')).toHaveTextContent('⚡');
  });

  it('marks the active mode pill with aria-pressed and a gradient ring', () => {
    renderToolbar({ mode: 'visual' });
    const visual = screen.getByTestId('mode-pill-visual');
    expect(visual).toHaveAttribute('aria-pressed', 'true');
    expect(visual.className).toContain('from-amber-500');
    expect(visual.className).toContain('ring-2');
    expect(screen.getByTestId('mode-pill-web')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('mode-pill-deep')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('mode-pill-fast')).toHaveAttribute('aria-pressed', 'false');
  });

  it('uses a horizontally scrollable mobile-first strip with touch targets', () => {
    renderToolbar();
    const strip = screen.getByTestId('composer-mode-pills');
    expect(strip.className).toContain('overflow-x-auto');
    expect(strip.className).toContain('flex-nowrap');
    expect(strip.className).toContain('no-scrollbar');
    const pill = screen.getByTestId('mode-pill-visual');
    // min-h-10 = 40px touch target on mobile, sm:min-h-9 = 36px on sm+.
    expect(pill.className).toContain('min-h-10');
    expect(pill.className).toContain('sm:min-h-9');
  });

  it('shows quick visual starter chips only when the draft is empty', () => {
    const { rerender } = render(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        onModeChange: vi.fn(),
        draft: '',
        isEnhanced: false,
        onEnhance: vi.fn(),
        onUndoEnhance: vi.fn(),
        onSelectStarter: vi.fn(),
        disabled: false,
        canWebSearch: true,
      }),
    );
    expect(screen.getByTestId('visual-starter-chips')).toBeInTheDocument();
    expect(screen.getByTestId('visual-starter-chip-jupiter')).toHaveTextContent(
      'What is Jupiter? (with photos)',
    );
    expect(screen.getByTestId('visual-starter-chip-black-holes')).toHaveTextContent(
      'How do Black Holes work?',
    );
    expect(screen.getByTestId('visual-starter-chip-dna-crispr')).toHaveTextContent(
      'Explain DNA & CRISPR visually',
    );
    expect(screen.getByTestId('visual-starter-chip-compare-models')).toHaveTextContent(
      'Compare top AI models',
    );
    expect(QUICK_VISUAL_STARTERS).toHaveLength(4);

    rerender(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        onModeChange: vi.fn(),
        draft: 'hello',
        isEnhanced: false,
        onEnhance: vi.fn(),
        onUndoEnhance: vi.fn(),
        onSelectStarter: vi.fn(),
        disabled: false,
        canWebSearch: true,
      }),
    );
    expect(screen.queryByTestId('visual-starter-chips')).not.toBeInTheDocument();
  });

  it('does not use the reserved "Starter prompts" label', () => {
    renderToolbar();
    expect(screen.queryByLabelText('Starter prompts')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Quick visual starters')).toBeInTheDocument();
  });
});

describe('ComposerColorToolbar interactions', () => {
  it('toggles each colorful mode pill and returns to chat when re-clicked', () => {
    const { onModeChange } = renderToolbar({ mode: 'chat' });
    fireEvent.click(screen.getByTestId('mode-pill-visual'));
    expect(onModeChange).toHaveBeenCalledWith('visual');
    fireEvent.click(screen.getByTestId('mode-pill-web'));
    expect(onModeChange).toHaveBeenCalledWith('web');
    fireEvent.click(screen.getByTestId('mode-pill-deep'));
    expect(onModeChange).toHaveBeenCalledWith('deep');
    fireEvent.click(screen.getByTestId('mode-pill-fast'));
    expect(onModeChange).toHaveBeenCalledWith('fast');
  });

  it('clicking the active pill returns to chat mode', () => {
    const { onModeChange } = renderToolbar({ mode: 'visual' });
    fireEvent.click(screen.getByTestId('mode-pill-visual'));
    expect(onModeChange).toHaveBeenCalledWith('chat');
  });

  it('disables the web pill when web search is unavailable', () => {
    renderToolbar({ canWebSearch: false });
    expect(screen.getByTestId('mode-pill-web')).toBeDisabled();
    expect(screen.getByTestId('mode-pill-visual')).not.toBeDisabled();
  });

  it('disables all pills while streaming', () => {
    renderToolbar({ disabled: true });
    expect(screen.getByTestId('mode-pill-visual')).toBeDisabled();
    expect(screen.getByTestId('mode-pill-web')).toBeDisabled();
    expect(screen.getByTestId('mode-pill-deep')).toBeDisabled();
    expect(screen.getByTestId('mode-pill-fast')).toBeDisabled();
  });

  it('enables Enhance only with a draft and swaps to Undo once enhanced', () => {
    const { rerender } = render(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        onModeChange: vi.fn(),
        draft: '',
        isEnhanced: false,
        onEnhance: vi.fn(),
        onUndoEnhance: vi.fn(),
        onSelectStarter: vi.fn(),
        disabled: false,
        canWebSearch: true,
      }),
    );
    expect(screen.getByTestId('enhance-prompt-button')).toBeDisabled();
    expect(screen.queryByTestId('undo-enhance-button')).not.toBeInTheDocument();

    rerender(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        onModeChange: vi.fn(),
        draft: 'what is jupiter',
        isEnhanced: false,
        onEnhance: vi.fn(),
        onUndoEnhance: vi.fn(),
        onSelectStarter: vi.fn(),
        disabled: false,
        canWebSearch: true,
      }),
    );
    expect(screen.getByTestId('enhance-prompt-button')).not.toBeDisabled();
    expect(screen.getByTestId('enhance-prompt-button')).toHaveTextContent('Enhance Prompt');

    rerender(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        onModeChange: vi.fn(),
        draft: JUPITER_ENHANCED,
        isEnhanced: true,
        onEnhance: vi.fn(),
        onUndoEnhance: vi.fn(),
        onSelectStarter: vi.fn(),
        disabled: false,
        canWebSearch: true,
      }),
    );
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();
    expect(screen.getByTestId('undo-enhance-button')).toHaveTextContent('Undo Enhance');
  });

  it('calls onEnhance and onUndoEnhance from the power-tool buttons', () => {
    const { onEnhance } = renderToolbar({ draft: 'what is jupiter' });
    fireEvent.click(screen.getByTestId('enhance-prompt-button'));
    expect(onEnhance).toHaveBeenCalledTimes(1);
  });

  it('selects a quick visual starter with its prompt and mode', () => {
    const { onSelectStarter } = renderToolbar();
    fireEvent.click(screen.getByTestId('visual-starter-chip-jupiter'));
    expect(onSelectStarter).toHaveBeenCalledTimes(1);
    const starter = onSelectStarter.mock.calls[0][0] as QuickVisualStarter;
    expect(starter.id).toBe('jupiter');
    expect(starter.mode).toBe('visual');
    expect(starter.prompt).toContain('Jupiter');
  });
});

describe('ComposerDock colorful integration', () => {
  it('renders the toolbar, starter chips, and preserves existing controls', () => {
    renderDock();
    expect(screen.getByTestId('composer-color-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('visual-starter-chips')).toBeInTheDocument();
    // Existing accessible controls are preserved.
    expect(screen.getByLabelText('Message Kavora')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Extended Thinking' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Web Search' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Attach context' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument();
  });

  it('exposes the active mode and glow on the chatbar container', () => {
    const { container } = renderDock({ extended: true });
    const wrap = container.querySelector('[data-composer-mode]');
    expect(wrap).toHaveAttribute('data-composer-mode', 'deep');
    const form = container.querySelector('.composer-dock') as HTMLElement;
    expect(form).toHaveAttribute('data-composer-mode', 'deep');
    expect(form.style.borderColor).toContain('167, 139, 250');
    // The accent ring/blur are driven by design tokens so component sources
    // stay free of raw dimensional values.
    expect(form.style.boxShadow).toContain('var(--space-1)');
    expect(form.style.boxShadow).toContain('var(--space-8)');
    expect(form.style.boxShadow).toContain('rgba(167, 139, 250');
  });

  it('enhances "what is jupiter" in 1 click and undoes with 1 click', () => {
    renderDock();
    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'what is jupiter' } });
    expect(screen.queryByTestId('visual-starter-chips')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('enhance-prompt-button'));
    expect(textarea.value).toBe(JUPITER_ENHANCED);
    expect(screen.getByTestId('undo-enhance-button')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('undo-enhance-button'));
    expect(textarea.value).toBe('what is jupiter');
    expect(screen.getByTestId('enhance-prompt-button')).toBeInTheDocument();
  });

  it('selecting the Jupiter starter fills the draft and activates visual mode', () => {
    const { container } = renderDock();
    fireEvent.click(screen.getByTestId('visual-starter-chip-jupiter'));
    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    expect(textarea.value).toContain('Jupiter');
    expect(container.querySelector('[data-composer-mode]')).toHaveAttribute(
      'data-composer-mode',
      'visual',
    );
    expect(screen.getByTestId('mode-pill-visual')).toHaveAttribute('aria-pressed', 'true');
  });

  it('appends the visual explain signal when sending in visual mode', () => {
    const { onSend } = renderDock();
    fireEvent.click(screen.getByTestId('mode-pill-visual'));
    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: 'What is Jupiter?' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    const sentText = onSend.mock.calls[0][0] as string;
    expect(sentText).toContain('What is Jupiter?');
    expect(sentText).toContain(VISUAL_EXPLAIN_SUFFIX);
    expect(onSend).toHaveBeenCalledWith(expect.stringContaining(VISUAL_EXPLAIN_SUFFIX), false, false);
  });

  it('appends the fast-mode signal when sending in fast mode', () => {
    const { onSend } = renderDock();
    fireEvent.click(screen.getByTestId('mode-pill-fast'));
    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: 'Summarize photosynthesis' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledWith(
      expect.stringContaining(FAST_MODE_SUFFIX),
      false,
      false,
    );
  });

  it('syncs the web pill with the webSearch prop and the deep pill with extended', () => {
    const { onWebSearchChange, onExtendedChange } = renderDock();
    fireEvent.click(screen.getByTestId('mode-pill-web'));
    expect(onWebSearchChange).toHaveBeenCalledWith(true);
    expect(onExtendedChange).toHaveBeenCalledWith(false);
    fireEvent.click(screen.getByTestId('mode-pill-deep'));
    expect(onExtendedChange).toHaveBeenCalledWith(true);
    expect(onWebSearchChange).toHaveBeenCalledWith(false);
  });

  it('preserves Enter-to-send and Shift+Enter-newline shortcuts', () => {
    const { onSend } = renderDock();
    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: 'Hello world' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('Hello world', false, false);
  });

  it('sends a plain chat turn without any mode suffix in chat mode', () => {
    const { onSend } = renderDock();
    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: 'Plain question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(onSend).toHaveBeenCalledWith('Plain question', false, false);
  });
});
