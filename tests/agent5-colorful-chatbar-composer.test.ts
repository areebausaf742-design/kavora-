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
  isEnhanceablePrompt,
  QUICK_VISUAL_STARTERS,
  VISUAL_EXPLAIN_SUFFIX,
  enhancePrompt,
  type ComposerColorMode,
  type QuickVisualStarter,
} from '@/components/chat/ComposerColorToolbar';

/** Matches any Unicode pictographic emoji (and its text/VS16 variants). */
const EMOJI_PATTERN = /[\p{Emoji_Presentation}\p{Extended_Pictographic}\u{FE0F}]/u;
/** Forbidden cartoon gradient hues — the palette is monochrome instead. */
const FORBIDDEN_COLOR_PATTERN = /\b(?:purple|violet|fuchsia|indigo)\b|#[\da-f]{3,8}\b/i;
/** Neon glow channel values that must never appear in the flagship sources. */
const NEON_CHANNEL_PATTERN =
  /245,\s*158,\s*11|52,\s*211,\s*153|59,\s*130,\s*246|56,\s*189,\s*248|34,\s*211,\s*238/;

const CHATBAR_SOURCES = [
  'src/components/chat/ComposerColorToolbar.tsx',
  'src/components/chat/ComposerDock.tsx',
  'src/components/chat/VoiceButton.tsx',
] as const;

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), 'utf8');
}

const JUPITER_ENHANCED =
  'Explain what Jupiter is in detail with verified photos, key planetary facts in a table, atmosphere/moons breakdown, and easy-to-understand analogies.';

function renderToolbar(overrides: Partial<{
  mode: ComposerColorMode;
  draft: string;
  disabled: boolean;
  onSelectStarter: Mock;
}> = {}) {
  const onSelectStarter = overrides.onSelectStarter ?? vi.fn();
  const { container } = render(
    createElement(ComposerColorToolbar, {
      mode: overrides.mode ?? 'chat',
      draft: overrides.draft ?? '',
      onSelectStarter,
      disabled: overrides.disabled ?? false,
    }),
  );
  return { container, onSelectStarter };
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

function openPopover() {
  fireEvent.click(screen.getByTestId('command-menu-trigger'));
  return screen.getByTestId('command-popover');
}

describe('enhancePrompt transformation', () => {
  it('upgrades "what is jupiter" into the rich structured prompt', () => {
    expect(enhancePrompt('what is jupiter')).toBe(JUPITER_ENHANCED);
  });

  it('handles casing and trailing question marks for Jupiter', () => {
    expect(enhancePrompt('What is Jupiter?')).toBe(JUPITER_ENHANCED);
    expect(enhancePrompt('what is jupiter?')).toBe(JUPITER_ENHANCED);
    expect(enhancePrompt('  what is jupiter  ')).toBe(JUPITER_ENHANCED);
    // Short drafts stay untouched; the Enhance control needs a longer prompt.
    expect(enhancePrompt('jupiter')).toBe('jupiter');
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

  it('never mangles code and build commands', () => {
    expect(enhancePrompt('write a python scraper')).toBe('write a python scraper');
    expect(enhancePrompt('create a react component')).toBe('create a react component');
    expect(enhancePrompt('fix the bug in my code')).toBe('fix the bug in my code');
    expect(enhancePrompt('build a website for my shop')).toBe('build a website for my shop');
    expect(enhancePrompt('debug this python error')).toBe('debug this python error');
  });

  it('leaves short and non-explanatory drafts unchanged', () => {
    expect(enhancePrompt('hi')).toBe('hi');
    expect(enhancePrompt('hello world')).toBe('hello world');
    expect(enhancePrompt('write a poem about the sea')).toBe('write a poem about the sea');
  });
});

describe('isEnhanceablePrompt guard', () => {
  it('accepts explanatory and question prompts of sufficient length', () => {
    expect(isEnhanceablePrompt('what is jupiter')).toBe(true);
    expect(isEnhanceablePrompt('how do black holes work')).toBe(true);
    expect(isEnhanceablePrompt('compare top AI models')).toBe(true);
    expect(isEnhanceablePrompt('Summarize photosynthesis')).toBe(true);
    expect(isEnhanceablePrompt('Tell me about Jupiter')).toBe(true);
  });

  it('rejects code and build commands', () => {
    expect(isEnhanceablePrompt('write a python scraper')).toBe(false);
    expect(isEnhanceablePrompt('create a react component')).toBe(false);
    expect(isEnhanceablePrompt('fix the bug in my code')).toBe(false);
    expect(isEnhanceablePrompt('build a website')).toBe(false);
  });

  it('rejects short, greeting, and already-refined drafts', () => {
    expect(isEnhanceablePrompt('hi')).toBe(false);
    expect(isEnhanceablePrompt('hello world')).toBe(false);
    expect(isEnhanceablePrompt(JUPITER_ENHANCED)).toBe(false);
    expect(isEnhanceablePrompt('')).toBe(false);
  });
});

describe('getComposerGlow monochrome contract', () => {
  it('returns the same neutral glow for every mode', () => {
    const glows: Record<ComposerColorMode, string> = {
      chat: getComposerGlow('chat').borderColor as string,
      visual: getComposerGlow('visual').borderColor as string,
      web: getComposerGlow('web').borderColor as string,
      deep: getComposerGlow('deep').borderColor as string,
      fast: getComposerGlow('fast').borderColor as string,
    };
    expect(new Set(Object.values(glows)).size).toBe(1);
    expect(glows.chat).toBe('var(--border)');
    for (const mode of ['chat', 'visual', 'web', 'deep', 'fast'] as const) {
      expect(getComposerGlow(mode).boxShadow).toBe('var(--shadow-sm)');
      expect(getComposerGlow(mode).borderColor).toBe('var(--border)');
    }
  });

  it('carries zero neon glow channels in any mode', () => {
    for (const mode of ['chat', 'visual', 'web', 'deep', 'fast'] as const) {
      const glow = getComposerGlow(mode);
      const serialized = `${glow.borderColor ?? ''} ${glow.boxShadow ?? ''}`;
      expect(NEON_CHANNEL_PATTERN.test(serialized)).toBe(false);
      expect(FORBIDDEN_COLOR_PATTERN.test(serialized)).toBe(false);
    }
  });
});

describe('ComposerColorToolbar hairline starters', () => {
  it('renders hairline starter rows with trailing arrows when empty', () => {
    const { container } = renderToolbar();
    expect(screen.getByTestId('composer-color-toolbar')).toBeInTheDocument();
    expect(screen.getByLabelText('Quick starters')).toBeInTheDocument();
    expect(container.querySelector('svg.lucide-arrow-up-right')).toBeInTheDocument();
    expect(QUICK_VISUAL_STARTERS).toHaveLength(4);
    for (const starter of QUICK_VISUAL_STARTERS) {
      const row = screen.getByTestId(`starter-row-${starter.id}`);
      expect(row).toHaveTextContent(starter.label);
      expect(row.className).toContain('border-t');
      expect(row.className).toContain('h-11');
      expect(row.className).toContain('text-sm');
      expect(row.className).toContain('text-[var(--text-muted)]');
      expect(row.className).toContain('hover:text-[var(--text)]');
    }
  });

  it('uses clean universal topics instead of developer jargon', () => {
    const labels = QUICK_VISUAL_STARTERS.map((starter) => starter.label);
    expect(labels).toContain('Explain photosynthesis simply');
    expect(labels).toContain('How do moon tides work?');
    expect(labels).toContain('Summarize the water cycle');
    expect(labels).toContain('Plan a weekend trip');
    expect(labels.join(' ')).not.toMatch(/AI models|CRISPR|API|regex/i);
  });

  it('renders no mode pills and no enhance controls', () => {
    renderToolbar();
    expect(screen.queryByTestId('mode-pill-visual')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mode-pill-web')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mode-pill-deep')).not.toBeInTheDocument();
    expect(screen.queryByTestId('mode-pill-fast')).not.toBeInTheDocument();
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('undo-enhance-button')).not.toBeInTheDocument();
  });

  it('hides starters once the draft is non-empty', () => {
    const { rerender } = render(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        draft: '',
        onSelectStarter: vi.fn(),
        disabled: false,
      }),
    );
    expect(screen.getByTestId('composer-color-toolbar')).toBeInTheDocument();

    rerender(
      createElement(ComposerColorToolbar, {
        mode: 'chat',
        draft: 'hello',
        onSelectStarter: vi.fn(),
        disabled: false,
      }),
    );
    expect(screen.queryByTestId('composer-color-toolbar')).not.toBeInTheDocument();
  });

  it('selects a starter with its prompt and mode', () => {
    const { onSelectStarter } = renderToolbar();
    fireEvent.click(screen.getByTestId('starter-row-moon-tides'));
    expect(onSelectStarter).toHaveBeenCalledTimes(1);
    const starter = onSelectStarter.mock.calls[0][0] as QuickVisualStarter;
    expect(starter.id).toBe('moon-tides');
    expect(starter.mode).toBe('visual');
    expect(starter.prompt).toContain('moon tides');
  });

  it('disables starter rows while streaming', () => {
    renderToolbar({ disabled: true });
    expect(screen.getByTestId('starter-row-photosynthesis')).toBeDisabled();
    expect(screen.getByTestId('starter-row-weekend-trip')).toBeDisabled();
  });
});

describe('ComposerDock flagship rail', () => {
  it('renders at most five persistent rail controls with flagship geometry', () => {
    const { container } = renderDock();
    const rail = screen.getByTestId('composer-rail');
    expect(rail.className).toContain('h-9');
    expect(rail.className).toContain('justify-between');
    const railButtons = Array.from(rail.querySelectorAll('button'));
    expect(railButtons.length).toBeLessThanOrEqual(5);
    expect(railButtons.length).toBe(4);

    const form = container.querySelector('.composer-dock') as HTMLElement;
    expect(form.className).toContain('p-3');
    expect(form.className).toContain('rounded-3xl');
    expect(form.className).toContain('gap-2');

    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    expect(textarea.className).toContain('text-base');
    expect(textarea.className).toContain('leading-6');
    expect(textarea.className).toContain('min-h-7');
  });

  it('uses a static Message Kavora placeholder with no rotation', () => {
    renderDock();
    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    expect(textarea).toHaveAttribute('placeholder', 'Message Kavora');
    expect(document.body.textContent).toContain('Message Kavora');
    expect(document.body.textContent).not.toContain('Design a zero-downtime');
    expect(document.body.textContent).not.toContain('Ask Kavora anything');
    expect(document.body.textContent).not.toContain('hidden race conditions');
  });

  it('renders the icon-only web search toggle with an active dot', () => {
    const { rerender } = render(
      createElement(ComposerDock, {
        streaming: false,
        onSend: vi.fn(() => true),
        onStop: vi.fn(),
        extended: false,
        onExtendedChange: vi.fn(),
        webSearch: false,
        onWebSearchChange: vi.fn(),
      }),
    );
    const toggle = screen.getByTestId('web-search-toggle');
    expect(toggle).toHaveAttribute('aria-label', 'Web Search');
    expect(toggle).toHaveAttribute('title', 'Search the web');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle.className).toContain('h-9');
    expect(toggle.className).toContain('w-9');
    expect(toggle.className).toContain('rounded-lg');
    expect(toggle.className).toContain('text-[var(--text-muted)]');
    expect(toggle.textContent).toBe('');
    expect(toggle.querySelector('.rounded-full')).not.toBeInTheDocument();

    rerender(
      createElement(ComposerDock, {
        streaming: false,
        onSend: vi.fn(() => true),
        onStop: vi.fn(),
        extended: false,
        onExtendedChange: vi.fn(),
        webSearch: true,
        onWebSearchChange: vi.fn(),
      }),
    );
    const active = screen.getByTestId('web-search-toggle');
    expect(active).toHaveAttribute('aria-pressed', 'true');
    expect(active.className).toContain('bg-[var(--hover)]');
    expect(active.className).toContain('text-[var(--text)]');
    const dot = active.querySelector('.rounded-full');
    expect(dot).toBeInTheDocument();
    expect((dot as HTMLElement).className).toContain('h-1.5');
    expect((dot as HTMLElement).className).toContain('w-1.5');
    expect((dot as HTMLElement).className).toContain('bg-[var(--text)]');
  });

  it('renders the icon-only voice button and circular send button', () => {
    renderDock();
    const voice = screen.getByTestId('voice-button');
    expect(voice).toHaveAttribute('aria-label', 'Voice');
    expect(voice).toHaveAttribute('title', 'Voice');
    expect(voice.className).toContain('h-9');
    expect(voice.className).toContain('w-9');
    expect(voice.className).toContain('rounded-lg');
    expect(voice.textContent).toBe('');

    const send = screen.getByTestId('send-button');
    expect(send).toHaveAttribute('aria-label', 'Send message');
    expect(send.className).toContain('h-9');
    expect(send.className).toContain('w-9');
    expect(send.className).toContain('rounded-full');
    expect(send.className).toContain('bg-[var(--text)]');
    expect(send.className).toContain('text-[var(--bg)]');
    expect(send).toBeDisabled();
  });

  it('keeps legacy controls out of the rail', () => {
    renderDock();
    expect(screen.queryByRole('button', { name: 'Extended Thinking' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach context' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach file' })).not.toBeInTheDocument();
    // The web toggle is icon-only: no visible text label in the rail.
    expect(screen.getByTestId('web-search-toggle')).toHaveTextContent('');
  });

  it('exposes the active mode and neutral glow on the chatbar container', () => {
    const { container } = renderDock({ extended: true });
    const wrap = container.querySelector('[data-composer-mode]');
    expect(wrap).toHaveAttribute('data-composer-mode', 'deep');
    const form = container.querySelector('.composer-dock') as HTMLElement;
    expect(form).toHaveAttribute('data-composer-mode', 'deep');
    expect(form.style.borderColor).toBe('var(--border)');
    expect(form.style.boxShadow).toBe('var(--shadow-sm)');
  });
});

describe('ComposerDock command popover', () => {
  it('opens the monochrome popover with attach and mode toggles', () => {
    renderDock();
    expect(screen.queryByTestId('command-popover')).not.toBeInTheDocument();
    const popover = openPopover();
    expect(popover.className).toContain('w-72');
    expect(popover.className).toContain('rounded-xl');
    expect(popover.className).toContain('p-1.5');
    expect(popover.className).toContain('z-50');
    expect(popover.className).toContain('border');
    expect(popover.className).toContain('bg-[var(--elevated)]');
    expect(popover.className).toContain('shadow-lg');
    expect(screen.getByTestId('popover-attach')).toHaveTextContent('Attach file');
    expect(screen.getByTestId('popover-deep')).toHaveTextContent('Deep Analysis');
    expect(screen.getByTestId('popover-visual')).toHaveTextContent('Visual Explain');
    expect(screen.getByTestId('popover-fast')).toHaveTextContent('Fast Mode');
    for (const testId of ['popover-attach', 'popover-deep', 'popover-visual', 'popover-fast']) {
      expect(screen.getByTestId(testId).className).toContain('h-9');
    }
  });

  it('toggles deep analysis independently of visual and fast', () => {
    const { onExtendedChange } = renderDock();
    openPopover();
    fireEvent.click(screen.getByTestId('popover-deep'));
    expect(onExtendedChange).toHaveBeenCalledWith(true);
    expect(screen.getByTestId('command-popover')).toBeInTheDocument();
  });

  it('keeps visual and fast mutually exclusive', () => {
    renderDock();
    openPopover();
    fireEvent.click(screen.getByTestId('popover-visual'));
    expect(screen.getByTestId('mode-chip-strip')).toHaveTextContent('Visual');
    expect(screen.getByTestId('popover-visual')).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(screen.getByTestId('popover-fast'));
    expect(screen.getByTestId('mode-chip-strip')).toHaveTextContent('Fast');
    expect(screen.getByTestId('mode-chip-strip')).not.toHaveTextContent('Visual');
    expect(screen.getByTestId('popover-fast')).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('popover-visual')).toHaveAttribute('aria-checked', 'false');
  });

  it('closes the popover after attach and on Escape', () => {
    renderDock();
    openPopover();
    fireEvent.click(screen.getByTestId('popover-attach'));
    expect(screen.queryByTestId('command-popover')).not.toBeInTheDocument();

    openPopover();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByTestId('command-popover')).not.toBeInTheDocument();
  });
});

describe('ComposerDock mode chip strip', () => {
  it('shows a dismissible Deep chip when extended is active', () => {
    const { onExtendedChange } = renderDock({ extended: true });
    const strip = screen.getByTestId('mode-chip-strip');
    expect(strip.className).toContain('flex-nowrap');
    expect(strip).toHaveTextContent('Deep');
    const chip = strip.querySelector('.rounded-md') as HTMLElement;
    expect(chip.className).toContain('h-6');
    expect(chip.className).toContain('px-2');
    expect(chip.className).toContain('bg-[var(--hover)]');
    expect(chip.className).toContain('text-xs');
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Deep mode' }));
    expect(onExtendedChange).toHaveBeenCalledWith(false);
  });

  it('renders no chip strip in plain chat mode', () => {
    renderDock();
    expect(screen.queryByTestId('mode-chip-strip')).not.toBeInTheDocument();
  });
});

describe('ComposerDock enhance guard', () => {
  it('enhances an explanatory draft in one click and undoes in one click', () => {
    renderDock();
    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'what is jupiter' } });
    expect(screen.queryByTestId('composer-color-toolbar')).not.toBeInTheDocument();

    const enhance = screen.getByTestId('enhance-prompt-button');
    expect(enhance).toHaveTextContent('Enhance');
    expect(enhance.className).toContain('h-9');
    expect(enhance.className).toContain('px-2.5');
    expect(enhance.className).toContain('rounded-lg');
    expect(enhance.className).toContain('text-xs');
    fireEvent.click(enhance);
    expect(textarea.value).toBe(JUPITER_ENHANCED);
    expect(screen.getByTestId('undo-enhance-button')).toHaveTextContent('Undo');

    fireEvent.click(screen.getByTestId('undo-enhance-button'));
    expect(textarea.value).toBe('what is jupiter');
    expect(screen.getByTestId('enhance-prompt-button')).toBeInTheDocument();
  });

  it('hides Enhance for short, greeting, and code drafts', () => {
    renderDock();
    const textarea = screen.getByLabelText('Message Kavora');
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: 'hi' } });
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: 'hello world' } });
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();

    fireEvent.change(textarea, { target: { value: 'write a python scraper' } });
    expect(screen.queryByTestId('enhance-prompt-button')).not.toBeInTheDocument();
    expect(screen.queryByTestId('undo-enhance-button')).not.toBeInTheDocument();
  });
});

describe('ComposerDock sending', () => {
  it('sends clean user text with no mode suffix pollution', () => {
    const { onSend } = renderDock();
    openPopover();
    fireEvent.click(screen.getByTestId('popover-visual'));
    fireEvent.keyDown(document, { key: 'Escape' });
    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: 'What is Jupiter?' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith('What is Jupiter?', false, false);
    const sentText = onSend.mock.calls[0][0] as string;
    expect(sentText).not.toContain('[Visual Explain Mode');
    expect(sentText).not.toContain('[Fast Mode');
    expect(sentText).not.toContain(VISUAL_EXPLAIN_SUFFIX);
    expect(sentText).not.toContain(FAST_MODE_SUFFIX);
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

  it('sends a plain chat turn in chat mode', () => {
    const { onSend } = renderDock();
    const textarea = screen.getByLabelText('Message Kavora');
    fireEvent.change(textarea, { target: { value: 'Plain question' } });
    fireEvent.click(screen.getByTestId('send-button'));
    expect(onSend).toHaveBeenCalledWith('Plain question', false, false);
  });

  it('selecting a starter fills the draft and activates its mode', () => {
    const { container } = renderDock();
    fireEvent.click(screen.getByTestId('starter-row-photosynthesis'));
    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    expect(textarea.value).toContain('photosynthesis');
    expect(container.querySelector('[data-composer-mode]')).toHaveAttribute(
      'data-composer-mode',
      'visual',
    );
    expect(screen.getByTestId('mode-chip-strip')).toHaveTextContent('Visual');
  });

  it('syncs the web toggle and deep popover with their props', () => {
    const { onWebSearchChange, onExtendedChange } = renderDock();
    fireEvent.click(screen.getByTestId('web-search-toggle'));
    expect(onWebSearchChange).toHaveBeenCalledWith(true);
    openPopover();
    fireEvent.click(screen.getByTestId('popover-deep'));
    expect(onExtendedChange).toHaveBeenCalledWith(true);
  });
});

describe('high-craft visual contract (no emojis, no purple, no neon)', () => {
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

  it('keeps every rendered class and the sources free of purple and neon', () => {
    const dock = renderDock();
    for (const element of Array.from(dock.container.querySelectorAll<HTMLElement>('*'))) {
      expect(FORBIDDEN_COLOR_PATTERN.test(element.className), element.className).toBe(false);
      expect(FORBIDDEN_COLOR_PATTERN.test(element.getAttribute('style') ?? '')).toBe(false);
      expect(NEON_CHANNEL_PATTERN.test(element.className), element.className).toBe(false);
    }
    for (const file of CHATBAR_SOURCES) {
      const source = readSource(file);
      expect(FORBIDDEN_COLOR_PATTERN.test(source), file).toBe(false);
      expect(NEON_CHANNEL_PATTERN.test(source), file).toBe(false);
    }
  });

  it('keeps the rotating placeholder machinery out of the sources', () => {
    const dockSource = readSource('src/components/chat/ComposerDock.tsx');
    expect(dockSource).not.toContain('DYNAMIC_PROMPTS');
    expect(dockSource).not.toContain('PROMPT_CYCLE_INTERVAL');
    expect(dockSource).not.toContain('setInterval');
    // The glow hook stays wired to the form, but now resolves to neutral
    // monochrome tokens instead of a neon override.
    expect(dockSource).toContain('getComposerGlow(mode)');
  });

  it('keeps deprecated suffix exports for backward-compatible imports', () => {
    expect(VISUAL_EXPLAIN_SUFFIX).toContain('[Visual Explain Mode');
    expect(FAST_MODE_SUFFIX).toContain('[Fast Mode');
  });
});
