import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, StrictMode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { ProviderHub } from '@/features/providers/ProviderHub';
import {
  PROVIDER_STORAGE_KEY,
  readProviderState,
} from '@/features/providers/provider-store';
import { BottomSheet, SheetOption } from '@/features/settings/BottomSheet';
import { AppearanceSection } from '@/features/settings/sections/AppearanceSection';
import { MemoryVault } from '@/features/memory/MemoryVault';
import { MEMORY_STORAGE_KEY } from '@/features/memory/memory-store';
import { ThemeProvider } from '@/components/layout/theme-provider';
import { WorkspaceShell } from '@/components/layout/WorkspaceShell';

/**
 * Regression suite for the frontend audit (themes, settings, chat shell,
 * workspace state, accessibility). Every test here failed against the code
 * before the fix and passes after it.
 */

beforeAll(() => {
  // Include the legacy addListener/removeListener pair: next-themes and some
  // polyfills still call them when present.
  window.matchMedia = vi
    .fn()
    .mockImplementation(() => ({
      matches: false,
      media: '',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })) as unknown as typeof window.matchMedia;
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.PointerEvent = MouseEvent as typeof PointerEvent;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
});

describe('Provider Hub model picker', () => {
  beforeEach(() => localStorage.clear());

  it('renders each distinct Gemini model once, without duplicate React keys', async () => {
    const consoleErrors: unknown[][] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      consoleErrors.push(args);
    });
    try {
      render(<ProviderHub />);
      const card = within(await screen.findByRole('article', { name: 'Google Gemini' }));
      // The Gemini catalogue advertises `gemini-3.8-flash` for two tiers; the
      // picker must show it once, not as two identical buttons sharing a React
      // key (which React warns about and which confuses pointer targeting).
      expect(card.getAllByRole('button', { name: 'gemini-3.8-flash' })).toHaveLength(1);
      expect(card.getAllByRole('button', { name: 'gemini-3.5-flash-lite' })).toHaveLength(1);
      expect(consoleErrors.filter((args) => String(args[0]).includes('same key'))).toHaveLength(0);
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps every distinct model reachable per tier after dedupe', async () => {
    render(<ProviderHub />);
    const card = within(await screen.findByRole('article', { name: 'Google Gemini' }));
    // Switch to the Pro tier: its default is the same flash model, still one button.
    fireEvent.click(card.getByRole('button', { name: 'Kavora Pro' }));
    expect(card.getAllByRole('button', { name: 'gemini-3.8-flash' })).toHaveLength(1);
    // Selecting a model persists a valid mapping for that tier.
    fireEvent.click(card.getByRole('button', { name: 'gemini-3.5-flash-lite' }));
    const saved = readProviderState(localStorage);
    expect(saved.models.gemini?.pro).toBe('gemini-3.5-flash-lite');
  });

  it('recovers from a saved model that is no longer supported instead of dead-ending', async () => {
    localStorage.setItem(
      PROVIDER_STORAGE_KEY,
      JSON.stringify({ models: { openai: { pro: 'not-a-model' } } }),
    );
    render(<ProviderHub />);
    // The banner explains what happened and what to do…
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('no longer supported');
    // …and the cards it points to must actually render, or the advice is a
    // dead end (regression: the provider grid stayed hidden forever).
    const card = within(await screen.findByRole('article', { name: 'OpenAI' }));
    // Choosing any advertised model overwrites the bad entry and clears the banner.
    fireEvent.click(card.getByRole('button', { name: 'gpt-4.1' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    const saved = readProviderState(localStorage);
    expect(saved.models.openai?.kavora).toBe('gpt-4.1');
    expect(saved).toMatchObject({ activeProvider: null, cleanMode: false });
  });

  it('falls back to defaults when provider storage is unreadable', async () => {
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage blocked');
    });
    try {
      render(<ProviderHub />);
      expect(await screen.findByRole('alert')).toHaveTextContent('Browser storage is unavailable.');
      // Cards still render so the page is usable; state stays at defaults.
      expect(await screen.findByRole('article', { name: 'OpenAI' })).toBeInTheDocument();
    } finally {
      getItem.mockRestore();
    }
  });
});

describe('settings BottomSheet option semantics', () => {
  it('wraps picker radios in a labelled radiogroup', async () => {
    render(
      <ThemeProvider>
        <AppearanceSection />
      </ThemeProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Theme' }));
    const dialog = await screen.findByRole('dialog');
    const group = within(dialog).getByRole('radiogroup', { name: 'Theme' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(within(group).getByRole('radio', { name: 'System' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('keeps confirmation sheets free of a radiogroup role', () => {
    render(
      <BottomSheet open onClose={() => undefined} title="Delete all chats?">
        <p>Are you sure?</p>
        <button type="button">Delete all chats</button>
      </BottomSheet>,
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });

  it('BottomSheet renders the group role only when asked', () => {
    const { rerender } = render(
      <BottomSheet open onClose={() => undefined} title="Pick one" listRole="radiogroup">
        <SheetOption label="One" selected onSelect={() => undefined} />
        <SheetOption label="Two" selected={false} onSelect={() => undefined} />
      </BottomSheet>,
    );
    expect(screen.getByRole('radiogroup', { name: 'Pick one' })).toBeInTheDocument();
    rerender(
      <BottomSheet open onClose={() => undefined} title="Pick one">
        <SheetOption label="One" selected onSelect={() => undefined} />
      </BottomSheet>,
    );
    expect(screen.queryByRole('radiogroup')).toBeNull();
  });
});

describe('collapsed sidebar accessibility', () => {
  beforeEach(() => localStorage.clear());

  it('keeps the visible icon rail in the accessibility tree when collapsed', async () => {
    render(<WorkspaceShell />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close sidebar' }));
    const aside = screen.getByRole('navigation', { name: 'Threads' }).parentElement;
    expect(aside).not.toHaveAttribute('aria-hidden', 'true');
    // Default (non-hidden) queries must find the rail controls: they stay
    // tabbable, so hiding them from assistive tech would strand focus.
    expect(screen.getByRole('button', { name: 'Expand sidebar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New thread' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search threads' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change theme' })).toBeInTheDocument();
  });

  it('exposes the rail again after expanding', async () => {
    render(<WorkspaceShell />);
    fireEvent.click(await screen.findByRole('button', { name: 'Close sidebar' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Expand sidebar' }));
    expect(screen.getByRole('button', { name: 'Close sidebar' })).toBeInTheDocument();
    const aside = screen.getByRole('navigation', { name: 'Threads' }).parentElement;
    expect(aside).not.toHaveAttribute('aria-hidden', 'true');
  });
});


describe('Memory Vault hydration parity', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('hydrates without mismatches when the saved vault differs from the defaults', async () => {
    // A returning user with a customized vault.
    localStorage.setItem(
      MEMORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: 'custom-1',
          title: 'My custom note',
          category: 'Persona',
          content: 'Custom content that differs from the seeded defaults.',
          pinned: false,
          tokenCount: 10,
          updatedAt: '2026-12-01T00:00:00.000Z',
        },
      ]),
    );

    // --- Simulate the server runtime: no window and no localStorage, so the
    // component must render the deterministic defaults.
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('localStorage', undefined);
    let serverHtml = '';
    try {
      serverHtml = renderToString(createElement(MemoryVault));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(serverHtml).not.toContain('My custom note');

    // --- Hydrate the real page with that exact markup. Before the fix this
    // threw a recoverable "Hydration failed because the server rendered text
    // didn't match the client" error and regenerated the whole tree.
    const container = document.createElement('div');
    container.innerHTML = serverHtml;
    document.body.appendChild(container);
    const errors: string[] = [];
    const spy = vi.spyOn(console, 'error').mockImplementation((...args) => {
      errors.push(args.map(String).join(' '));
    });
    const root = hydrateRoot(
      container,
      createElement(StrictMode, null, createElement(MemoryVault)),
      {
        onRecoverableError: (error) => {
          const message =
            error instanceof Error ? error.message : String(error);
          errors.push(`recoverable: ${message}`);
        },
      },
    );
    try {
      // Let the load effect run and the saved vault render.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(errors).toHaveLength(0);
      // The saved vault is loaded after hydration and survives.
      expect(container.textContent).toContain('My custom note');
    } finally {
      spy.mockRestore();
      root.unmount();
      container.remove();
    }
    const stored = JSON.parse(
      localStorage.getItem(MEMORY_STORAGE_KEY) || '[]',
    ) as Array<{ title: string }>;
    expect(stored.map((item) => item.title)).toContain('My custom note');
  });
});
