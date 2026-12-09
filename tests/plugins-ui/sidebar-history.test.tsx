import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsWorkspace } from '@/components/plugins/PluginsWorkspace';
import { WorkspaceProvider } from '@/components/layout/WorkspaceProvider';
import { WorkspaceShell } from '@/components/layout/WorkspaceShell';
import { TooltipProvider } from '@/components/ui/tooltip';
import { STORAGE_KEY } from '@/lib/workspace-storage';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/plugins',
}));

vi.mock('@/features/settings/use-theme-preference', () => ({
  useThemePreference: () => ({
    data: {
      chat: {
        responseStyle: 'balanced',
        defaultExtendedThinking: false,
        webSearchDefault: false,
        deepResearchDefault: false,
      },
    },
    setThemePreference: vi.fn(),
  }),
}));

vi.mock('@/components/plugins/PluginsMarketplace', () => ({
  PluginsMarketplace: () => <div data-testid="marketplace">marketplace</div>,
}));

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

const savedSnapshot = {
  version: 1,
  threads: [
    {
      id: 'saved-thread',
      title: 'Persisted planning conversation',
      group: 'Today',
      updatedAt: '2026-12-09T10:00:00.000Z',
      modelId: 'kavora',
    },
  ],
  conversations: {
    'saved-thread': [
      { id: 'question-1', role: 'user', content: 'Remember this persisted question' },
      { id: 'answer-1', role: 'assistant', content: 'Remember this persisted answer' },
    ],
  },
  activeId: null,
  modelId: 'kavora',
  settings: { systemInstructions: '', defaultExtendedThinking: false },
};

function renderPlugins() {
  return render(
    <TooltipProvider>
      <PluginsWorkspace />
    </TooltipProvider>,
  );
}

function workspaceRoute(route: 'plugins' | 'chat') {
  return (
    <TooltipProvider>
      <WorkspaceProvider>
        {route === 'plugins' ? <PluginsWorkspace /> : <WorkspaceShell />}
      </WorkspaceProvider>
    </TooltipProvider>
  );
}

describe('Plugins sidebar chat history', () => {
  beforeEach(() => {
    localStorage.clear();
    push.mockClear();
    localStorage.setItem(STORAGE_KEY, JSON.stringify(savedSnapshot));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('loads and displays persisted conversations instead of the empty state', async () => {
    renderPlugins();

    expect(
      await screen.findByRole('button', { name: 'Persisted planning conversation' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('No conversations yet')).not.toBeInTheDocument();
  });

  it('returns to the chat route when a saved conversation is selected', async () => {
    renderPlugins();

    fireEvent.click(await screen.findByRole('button', { name: 'Persisted planning conversation' }));

    expect(push).toHaveBeenCalledWith('/chat');
  });

  it('keeps the selected thread in shared state and loads its messages on Chat', async () => {
    const { rerender } = render(workspaceRoute('plugins'));

    fireEvent.click(await screen.findByRole('button', { name: 'Persisted planning conversation' }));
    expect(push).toHaveBeenCalledWith('/chat');

    // The root provider stays mounted across the route change, just as it does
    // in the App Router, so the Chat page receives the selection made above.
    rerender(workspaceRoute('chat'));

    expect(await screen.findByText('Remember this persisted question')).toBeInTheDocument();
    expect(screen.getByText('Remember this persisted answer')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Persisted planning conversation' }),
    ).toBeInTheDocument();
  });

  it('hydrates database-only history without flashing the empty state', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...savedSnapshot,
        threads: [],
        conversations: {},
        activeId: null,
      }),
    );

    const remoteThread = {
      id: 'database-thread',
      title: 'Conversation stored in the database',
      group: 'Today',
      updatedAt: '2026-12-09T11:00:00.000Z',
      modelId: 'kavora',
      version: 1,
    };
    let releaseThreads!: (response: Response) => void;
    const pendingThreads = new Promise<Response>((resolve) => {
      releaseThreads = resolve;
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith('/api/threads?')) return pendingThreads;
      if (url.startsWith('/api/artifacts?')) {
        return Response.json({ items: [], nextCursor: null });
      }
      if (url === '/api/threads/database-thread') {
        return Response.json({
          thread: remoteThread,
          messages: [
            {
              id: 'database-message',
              role: 'user',
              content: 'This conversation only exists in the database',
              artifactId: null,
              sequence: 1,
            },
          ],
          artifacts: [],
        });
      }
      throw new Error(`Unexpected workspace request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <TooltipProvider>
        <WorkspaceProvider sync>
          <PluginsWorkspace />
        </WorkspaceProvider>
      </TooltipProvider>,
    );

    expect(await screen.findByText('Loading conversations…')).toBeInTheDocument();
    expect(screen.queryByText('No conversations yet')).not.toBeInTheDocument();

    await act(async () => {
      releaseThreads(Response.json({ items: [remoteThread], nextCursor: null }));
    });

    expect(
      await screen.findByRole('button', { name: 'Conversation stored in the database' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('No conversations yet')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/threads/database-thread', expect.any(Object));
  });
});
