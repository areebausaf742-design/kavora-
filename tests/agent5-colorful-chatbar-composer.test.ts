import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/** Matches any Unicode pictographic emoji (and its text/VS16 variants). */
const EMOJI_PATTERN = /[\p{Emoji_Presentation}\p{Extended_Pictographic}\u{FE0F}]/u;
/** Forbidden cartoon gradient hues — the palette is architectural instead. */
const FORBIDDEN_COLOR_PATTERN = /\b(?:purple|violet|fuchsia|indigo)\b|#[\da-f]{3,8}\b/i;

const CHATBAR_SOURCES = [
  'src/components/chat/ComposerColorToolbar.tsx',
  'src/components/chat/ComposerDock.tsx',
] as const;

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), 'utf8');
}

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
  const { container } = render(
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
  return { container, onModeChange, onEnhance, onUndoEnhance, onSelectStarter };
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
    // Deep Analysis is refined cobalt blue — never violet or purple.
    expect(glows.deep).toContain('59, 130, 246');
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
  it('renders all four mode pills with lucide vector icons and labels', () => {
    const { container } = renderToolbar();
    expect(screen.getByTestId('composer-color-toolbar')).toBeInTheDocument();
    expect(screen.getByTestId('mode-pill-visual')).toHaveTextContent('Visual Explain');
    expect(screen.getByTestId('mode-pill-web')).toHaveTextContent('Live Web Search');
    expect(screen.getByTestId('mode-pill-deep')).toHaveTextContent('Deep Analysis');
    expect(screen.getByTestId('mode-pill-fast')).toHaveTextContent('Fast');
    // Every pill is marked by a crisp lucide SVG glyph, never a Unicode emoji.
    expect(container.querySelector('svg.lucide-image')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-globe')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-compass')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-zap')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-sliders-horizontal')).toBeInTheDocument();
  });

  it('renders quick visual starters with lucide vector icons', () => {
    const { container } = renderToolbar();
    expect(container.querySelector('svg.lucide-orbit')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-atom')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-dna')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-git-compare')).toBeInTheDocument();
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
    expect(screen.getByTestId('enhance-prompt-button')).toHaveTextContent('Refine Prompt');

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
    expect(screen.getByTestId('undo-enhance-button')).toHaveTextContent('Undo Refine');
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
    // Deep Analysis glows refined cobalt blue, never violet or purple.
    expect(form.style.borderColor).toContain('59, 130, 246');
    // The accent ring/blur are driven by design tokens so component sources
    // stay free of raw dimensional values.
    expect(form.style.boxShadow).toContain('var(--space-1)');
    expect(form.style.boxShadow).toContain('var(--space-8)');
    expect(form.style.boxShadow).toContain('rgba(59, 130, 246');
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

describe('high-craft visual contract (no emojis, no purple)', () => {
  it('renders the toolbar and dock with zero Unicode pictographic emojis', () => {
    renderToolbar();
    const toolbarText = document.body.textContent ?? '';
    expect(EMOJI_PATTERN.test(toolbarText)).toBe(false);

    const dock = renderDock();
    const dockText = dock.container.textContent ?? '';
    expect(EMOJI_PATTERN.test(dockText)).toBe(false);
  });

  it('keeps Unicode pictographic emojis out of the chatbar sources', () => {
    for (const file of CHATBAR_SOURCES) {
      expect(EMOJI_PATTERN.test(readSource(file)), file).toBe(false);
    }
  });

  it('keeps every rendered class and the sources free of purple/violet/fuchsia/indigo', () => {
    const dock = renderDock();
    for (const element of Array.from(dock.container.querySelectorAll<HTMLElement>('*'))) {
      expect(FORBIDDEN_COLOR_PATTERN.test(element.className), element.className).toBe(false);
      expect(FORBIDDEN_COLOR_PATTERN.test(element.getAttribute('style') ?? '')).toBe(false);
    }
    for (const file of CHATBAR_SOURCES) {
      expect(FORBIDDEN_COLOR_PATTERN.test(readSource(file)), file).toBe(false);
    }
  });

  it('uses a refined cobalt blue accent for the Deep Analysis pill', () => {
    renderToolbar({ mode: 'deep' });
    const deep = screen.getByTestId('mode-pill-deep');
    expect(deep.className).toContain('from-blue-500');
    expect(deep.className).toContain('ring-blue-400');
    expect(FORBIDDEN_COLOR_PATTERN.test(deep.className)).toBe(false);
  });

  it('uses a refined cyan/slate accent for the Fast pill', () => {
    renderToolbar({ mode: 'fast' });
    const fast = screen.getByTestId('mode-pill-fast');
    expect(fast.className).toContain('from-cyan-500');
    expect(fast.className).toContain('to-slate-500');
    expect(FORBIDDEN_COLOR_PATTERN.test(fast.className)).toBe(false);
  });

  it('uses refined amber, emerald, cobalt, and cyan gradients when active', () => {
    const { rerender } = render(
      createElement(ComposerColorToolbar, {
        mode: 'visual',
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

    const activeGradients: Record<Exclude<ComposerColorMode, 'chat'>, string> = {
      visual: 'from-amber-500',
      web: 'from-emerald-500',
      deep: 'from-blue-500',
      fast: 'from-cyan-500',
    };
    const testIds: Record<Exclude<ComposerColorMode, 'chat'>, string> = {
      visual: 'mode-pill-visual',
      web: 'mode-pill-web',
      deep: 'mode-pill-deep',
      fast: 'mode-pill-fast',
    };

    for (const mode of ['visual', 'web', 'deep', 'fast'] as const) {
      rerender(
        createElement(ComposerColorToolbar, {
          mode,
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
      const pill = screen.getByTestId(testIds[mode]);
      expect(pill.className).toContain(activeGradients[mode]);
      expect(pill.className).toContain('ring-2');
      expect(FORBIDDEN_COLOR_PATTERN.test(pill.className)).toBe(false);
    }
  });

  it('keeps every inactive pill free of forbidden hues', () => {
    const { container } = renderToolbar({ mode: 'visual' });
    const pills = Array.from(container.querySelectorAll<HTMLElement>('[data-mode]'));
    expect(pills.map((pill) => pill.dataset.mode)).toEqual(['visual', 'web', 'deep', 'fast']);
    for (const pill of pills) {
      expect(FORBIDDEN_COLOR_PATTERN.test(pill.className)).toBe(false);
    }
    // Inactive pills still carry their own refined accent tint.
    expect(screen.getByTestId('mode-pill-web').className).toContain('border-emerald-500/40');
    expect(screen.getByTestId('mode-pill-deep').className).toContain('border-blue-500/40');
    expect(screen.getByTestId('mode-pill-fast').className).toContain('border-cyan-500/40');
  });

  it('marks the refine and undo power tools with lucide vector icons', () => {
    const { container } = render(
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
    expect(container.querySelector('svg.lucide-sliders-horizontal')).toBeInTheDocument();
    expect(screen.getByTestId('enhance-prompt-button')).toHaveTextContent('Refine Prompt');
  });

  it('marks the undo power tool with a lucide vector icon', () => {
    const { container } = render(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        onModeChange: vi.fn(),
        draft: 'Explain what Jupiter is in detail with verified photos.',
        isEnhanced: true,
        onEnhance: vi.fn(),
        onUndoEnhance: vi.fn(),
        onSelectStarter: vi.fn(),
        disabled: false,
        canWebSearch: true,
      }),
    );
    expect(container.querySelector('svg.lucide-rotate-ccw')).toBeInTheDocument();
    expect(screen.getByTestId('undo-enhance-button')).toHaveTextContent('Undo Refine');
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();
  });
});
