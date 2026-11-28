import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommandPalette } from '@/components/layout/CommandPalette';
import { KAVORA_STUDIOS, Sidebar } from '@/components/layout/Sidebar';
import { WorkspaceShell } from '@/components/layout/WorkspaceShell';
import { MEMORY_STORAGE_KEY, saveMemories, type MemoryItem } from '@/features/memory/memory-store';
import {
  defaultState,
  PROVIDER_STORAGE_KEY,
  readProviderState,
  saveProviderState,
} from '@/features/providers/provider-store';
import { useWorkspace } from '@/hooks/use-workspace';
import { initialThreads } from '@/lib/mock-threads';
import { STORAGE_KEY } from '@/lib/workspace-storage';

beforeAll(() => {
  window.matchMedia = vi.fn().mockImplementation(() => ({
    matches: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.PointerEvent = MouseEvent as typeof PointerEvent;
  window.HTMLElement.prototype.hasPointerCapture = () => false;
  window.HTMLElement.prototype.setPointerCapture = vi.fn();
  window.HTMLElement.prototype.releasePointerCapture = vi.fn();
});

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function sseResponse(events: readonly unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

const EXPECTED_STUDIOS: ReadonlyArray<[string, string]> = [
  ['Workspace', '/'],
  ['Live AI Providers', '/providers'],
  ['Deep Research', '/research'],
  ['Enterprise Evals', '/evals'],
  ['Multi-Model Arena', '/compare'],
  ['Prompt Optimizer', '/prompts'],
  ['Memory Vault', '/memory'],
  ['Agent Workflows', '/workflows'],
  ['Telemetry Observatory', '/analytics'],
  ['Code & Diff Artifacts', '/artifacts'],
  ['Design System', '/design'],
];

describe('Kavora Studio Launchpad in Sidebar and CommandPalette', () => {
  it('renders all 11 Kavora Studio links in the Sidebar and clears demo threads in 1 click', async () => {
    render(<WorkspaceShell />);

    const studiosSection = screen.getByRole('region', { name: 'Studios' });
    expect(within(studiosSection).getByRole('heading', { name: 'Studios' })).toBeInTheDocument();
    expect(KAVORA_STUDIOS).toHaveLength(11);

    for (const [label, href] of EXPECTED_STUDIOS) {
      const link = within(studiosSection).getByRole('link', { name: label });
      expect(link).toHaveAttribute('href', href);
    }

    // Seeded demo thread is visible initially, then wiped cleanly on 1 click.
    expect(screen.getByRole('button', { name: 'Product launch roadmap' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Clear demo threads/ }));

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: 'Product launch roadmap' }),
      ).not.toBeInTheDocument();
    });
    expect(screen.getByText('No conversations yet')).toBeInTheDocument();
    expect(readProviderState(localStorage).cleanMode).toBe(true);
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toMatchObject({
      threads: [],
      activeId: null,
    });
  });

  it('calls custom clearDemoThreads callback when provided to Sidebar directly', () => {
    const clearSpy = vi.fn();
    render(
      <Sidebar
        threads={initialThreads}
        activeId="1"
        toggle={vi.fn()}
        newThread={vi.fn()}
        search={vi.fn()}
        select={vi.fn()}
        pin={vi.fn()}
        rename={vi.fn()}
        remove={vi.fn()}
        reset={vi.fn()}
        clearDemoThreads={clearSpy}
        setTheme={vi.fn()}
        exportThread={vi.fn()}
        openSettings={vi.fn()}
        openShortcuts={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Clear demo threads/ }));
    expect(clearSpy).toHaveBeenCalledTimes(1);
  });

  it('exposes matching Studio jump commands in CommandPalette Cmd+K and filters by name or route', () => {
    const close = vi.fn();
    const onNavigate = vi.fn();

    render(
      <CommandPalette
        open
        close={close}
        threads={initialThreads}
        select={vi.fn()}
        newThread={vi.fn()}
        toggle={vi.fn()}
        setTheme={vi.fn()}
        onExportMarkdown={vi.fn()}
        onExportJson={vi.fn()}
        onImportSession={vi.fn()}
        openSettings={vi.fn()}
        openShortcuts={vi.fn()}
        onNavigate={onNavigate}
      />,
    );

    const results = screen.getByRole('listbox', { name: 'Search results' });
    for (const [label, href] of EXPECTED_STUDIOS) {
      const option = within(results).getByRole('option', {
        name: new RegExp(`Open ${label}`, 'i'),
      });
      expect(option).toHaveAttribute('href', href);
    }

    const search = screen.getByRole('combobox', { name: 'Search threads and actions' });
    fireEvent.change(search, { target: { value: '/evals' } });
    const evalOption = within(results).getByRole('option', { name: /Open Enterprise Evals/i });
    expect(evalOption).toHaveAttribute('href', '/evals');

    fireEvent.keyDown(search, { key: 'Enter' });
    expect(onNavigate).toHaveBeenCalledWith('/evals');
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('useWorkspace live BYOK provider, Memory Vault, and clean mode wiring', () => {
  it('forwards active BYOK provider headers, providerConfig, and pinned memories on send and regenerate', async () => {
    saveProviderState(localStorage, {
      ...defaultState,
      activeProvider: 'openai',
      keys: { openai: 'sk-live-byok-test-key' },
      models: { openai: { pro: 'gpt-4.1' } },
    });

    const memories: MemoryItem[] = [
      {
        id: 'mem-pinned-1',
        title: 'Strict Architecture Rule',
        category: 'Architecture',
        content: 'Always validate tenant boundaries before running queries.',
        pinned: true,
        tokenCount: 14,
        updatedAt: '2026-11-28T00:00:00.000Z',
      },
      {
        id: 'mem-unpinned-1',
        title: 'Draft Scratchpad',
        category: 'Domain Knowledge',
        content: 'Unpinned scratch note that should stay excluded.',
        pinned: false,
        tokenCount: 10,
        updatedAt: '2026-11-28T00:00:00.000Z',
      },
    ];
    saveMemories(memories);

    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
        void _input;
        void _init;
        return sseResponse([
          { type: 'delta', content: 'Grounded live answer.' },
          {
            type: 'meta',
            usage: {
              promptTokens: 80,
              completionTokens: 20,
              totalTokens: 100,
              latencyMs: 190,
              mode: 'live',
            },
          },
          { type: 'done' },
        ]);
      },
    );
    vi.stubGlobal('fetch', fetchMock);

    const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));
    await waitFor(() => expect(result.current.ready).toBe(true));

    expect(result.current.activeProvider).toBe('openai');
    expect(result.current.modeLabel).toBe('LIVE AI');

    act(() => {
      result.current.updateSettings({ systemInstructions: 'Lead with decisions.' });
    });
    act(() => {
      expect(result.current.send('Review our multi-tenant database layer', true)).toBe(true);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, firstInit] = fetchMock.mock.calls[0]!;
    const headers = firstInit?.headers as Record<string, string>;
    expect(headers['x-kavora-provider']).toBe('openai');
    expect(headers['x-kavora-api-key']).toBe('sk-live-byok-test-key');
    expect(headers['x-kavora-model']).toBe('gpt-4.1');

    const firstBody = JSON.parse(String(firstInit?.body)) as {
      systemInstructions?: string;
      providerConfig?: { provider: string; apiKey?: string; upstreamModel?: string };
    };
    expect(firstBody.providerConfig).toEqual({
      provider: 'openai',
      apiKey: 'sk-live-byok-test-key',
      upstreamModel: 'gpt-4.1',
    });
    expect(firstBody.systemInstructions).toContain('Lead with decisions.');
    expect(firstBody.systemInstructions).toContain('Strict Architecture Rule');
    expect(firstBody.systemInstructions).toContain(
      'Always validate tenant boundaries before running queries.',
    );
    expect(firstBody.systemInstructions).not.toContain('Unpinned scratch note');

    // Regenerating the assistant reply forwards the exact same BYOK headers & pinned memory context.
    const activeMessages =
      result.current.state.conversations[result.current.state.activeId ?? ''] ?? [];
    const lastAssistant = activeMessages[activeMessages.length - 1];
    act(() => {
      result.current.revise(lastAssistant.id);
    });
    await waitFor(() => expect(result.current.streaming).toBe(false));

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, secondInit] = fetchMock.mock.calls[1]!;
    const secondHeaders = secondInit?.headers as Record<string, string>;
    expect(secondHeaders['x-kavora-provider']).toBe('openai');
    expect(secondHeaders['x-kavora-api-key']).toBe('sk-live-byok-test-key');
    expect(secondHeaders['x-kavora-model']).toBe('gpt-4.1');
    const secondBody = JSON.parse(String(secondInit?.body)) as {
      systemInstructions?: string;
      providerConfig?: { provider: string; apiKey?: string; upstreamModel?: string };
    };
    expect(secondBody.providerConfig).toEqual({
      provider: 'openai',
      apiKey: 'sk-live-byok-test-key',
      upstreamModel: 'gpt-4.1',
    });
    expect(secondBody.systemInstructions).toContain('Strict Architecture Rule');
    expect(localStorage.getItem(MEMORY_STORAGE_KEY)).toContain('Strict Architecture Rule');
  });

  it('starts with an empty threads list when cleanWorkspaceMode / Real AI Only Mode is enabled', async () => {
    localStorage.setItem(
      PROVIDER_STORAGE_KEY,
      JSON.stringify({
        activeProvider: 'anthropic',
        cleanWorkspaceMode: true,
        keys: { anthropic: 'sk-ant-clean-mode-key' },
        models: {},
      }),
    );

    const { result } = renderHook(() => useWorkspace({ transport: 'local' }));
    await waitFor(() => expect(result.current.ready).toBe(true));

    expect(result.current.cleanMode).toBe(true);
    expect(result.current.state.threads).toEqual([]);
    expect(result.current.state.activeId).toBeNull();
    expect(result.current.modeLabel).toBe('LIVE AI');
  });

  it('replaces LOCAL DEMO badges with LIVE AI in the workspace when an active provider is set', async () => {
    saveProviderState(localStorage, {
      ...defaultState,
      activeProvider: 'gemini',
      keys: { gemini: 'gm-live-provider-key' },
      models: {},
    });

    render(<WorkspaceShell />);

    await waitFor(() => {
      const liveBadges = screen.getAllByText('LIVE AI');
      expect(liveBadges.length).toBeGreaterThan(0);
    });
    expect(screen.queryByText('LOCAL DEMO')).not.toBeInTheDocument();
  });
});
