import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WorkspaceShell } from '@/components/layout/WorkspaceShell';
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

const storedSettings = { systemInstructions: '', defaultExtendedThinking: true };
const demoSnapshot = {
  version: 1,
  threads: [
    { id: '1', title: 'Product launch roadmap', group: 'Pinned', updatedAt: 'x', modelId: 'pro' },
    {
      id: '2',
      title: 'Writing that sounds like me',
      group: 'Pinned',
      updatedAt: 'x',
      modelId: 'kavora',
    },
    {
      id: 'thread-3',
      title: 'Write a typed roadmap for a small team',
      group: 'Today',
      updatedAt: 'x',
      modelId: 'pro',
    },
    {
      id: 'thread-4',
      title: 'Plan a calmer workweek',
      group: 'Today',
      updatedAt: 'x',
      modelId: 'kavora',
    },
  ],
  conversations: {},
  activeId: '1',
  modelId: 'pro',
  settings: storedSettings,
};

/**
 * These cases run with NODE_ENV=production so the hook and sidebar take the
 * same branch a real visitor does, instead of the Vitest fixture branch.
 */
describe('browser demo purge', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('VITEST', '');
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    localStorage.clear();
  });

  it('shows an empty sidebar on a fresh visit with no stored workspace', async () => {
    render(<WorkspaceShell />);
    await waitFor(() => expect(screen.getByText('No conversations yet')).toBeInTheDocument());
    expect(screen.queryByText('Pinned')).not.toBeInTheDocument();
    expect(screen.queryByText('Today')).not.toBeInTheDocument();
  });

  it('purges a previously saved demo snapshot from localStorage and the sidebar', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(demoSnapshot));

    render(<WorkspaceShell />);

    await waitFor(() => expect(screen.getByText('No conversations yet')).toBeInTheDocument());
    expect(
      screen.queryByRole('button', { name: 'Product launch roadmap' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Write a typed roadmap for a small team' }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText('Pinned')).not.toBeInTheDocument();

    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as {
      threads: { title: string }[];
    };
    expect(stored.threads.map((thread) => thread.title)).toEqual(['New thread']);
  });

  it('still shows the user’s own threads alongside a purged demo seed', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        ...demoSnapshot,
        threads: [
          ...demoSnapshot.threads,
          { id: 'user-1', title: 'My own notes', group: 'Today', updatedAt: 'x', modelId: 'pro' },
        ],
        conversations: {
          'user-1': [{ id: 'user-1-m', role: 'user', content: 'A real question' }],
        },
      }),
    );

    render(<WorkspaceShell />);

    expect(await screen.findByRole('button', { name: 'My own notes' })).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Product launch roadmap' }),
    ).not.toBeInTheDocument();
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY)!) as {
      threads: { title: string }[];
    };
    expect(stored.threads.map((thread) => thread.title)).toEqual(['My own notes']);
  });
});
