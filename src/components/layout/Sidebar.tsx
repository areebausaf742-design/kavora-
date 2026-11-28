'use client';
import Link from 'next/link';
import { MoreHorizontal, PanelLeftClose, Plus, Search, SunMoon } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, ScrollArea, Tooltip } from '@/components/ui';
import {
  readProviderState,
  setCleanMode,
  WORKSPACE_SYNC_EVENT,
} from '@/features/providers/provider-store';
import { initialThreads } from '@/lib/mock-threads';
import type { ExportFormat } from '@/lib/session-io';
import { isBrowserRuntime, isDemoThread } from '@/lib/workspace-storage';
import type { Thread } from '@/types/workspace';

export const KAVORA_STUDIOS = [
  { id: 'workspace', label: 'Workspace', href: '/' },
  { id: 'providers', label: 'Live AI Providers', href: '/providers' },
  { id: 'research', label: 'Deep Research', href: '/research' },
  { id: 'evals', label: 'Enterprise Evals', href: '/evals' },
  { id: 'compare', label: 'Multi-Model Arena', href: '/compare' },
  { id: 'prompts', label: 'Prompt Optimizer', href: '/prompts' },
  { id: 'memory', label: 'Memory Vault', href: '/memory' },
  { id: 'workflows', label: 'Agent Workflows', href: '/workflows' },
  { id: 'analytics', label: 'Telemetry Observatory', href: '/analytics' },
  { id: 'artifacts', label: 'Code & Diff Artifacts', href: '/artifacts' },
  { id: 'design', label: 'Design System', href: '/design' },
] as const;

export function ThemeToggle({ setTheme }: { setTheme: (theme: string) => void }) {
  return (
    <DropdownMenu
      trigger={
        <Button aria-label="Change theme">
          <SunMoon />
        </Button>
      }
    >
      {['Light', 'Dark', 'System'].map((theme) => (
        <MenuItem key={theme} onSelect={() => setTheme(theme.toLowerCase())}>
          {theme}
        </MenuItem>
      ))}
    </DropdownMenu>
  );
}

export function Sidebar({
  threads,
  activeId,
  toggle,
  newThread,
  search,
  select,
  pin,
  rename,
  remove,
  reset,
  clearDemoThreads,
  setTheme,
  exportThread,
  openSettings,
  openShortcuts,
}: {
  threads: Thread[];
  activeId: string | null;
  toggle: () => void;
  newThread: () => void;
  search: () => void;
  select: (id: string) => void;
  pin: (id: string) => void;
  rename: (thread: Thread) => void;
  remove: (id: string) => void;
  reset: () => void;
  clearDemoThreads?: () => void;
  setTheme: (theme: string) => void;
  exportThread: (thread: Thread, format: ExportFormat) => void;
  openSettings: () => void;
  openShortcuts: () => void;
}) {
  // Real browsers never list seeded demo threads, and the single empty
  // placeholder a fresh session starts with stays hidden until the user has
  // more than one thread. The list is therefore 100% empty before any message.
  const isRealBrowser = isBrowserRuntime();
  const userThreads = isRealBrowser ? threads.filter((thread) => !isDemoThread(thread)) : threads;
  const visibleThreads =
    isRealBrowser && userThreads.length <= 1
      ? userThreads.filter((thread) => thread.title.trim().toLowerCase() !== 'new thread')
      : userThreads;

  const handleClearDemoThreads = () => {
    if (clearDemoThreads) {
      clearDemoThreads();
      return;
    }
    try {
      setCleanMode(localStorage, readProviderState(localStorage), true);
    } catch {
      // Storage may be unavailable; continue removing demo threads in memory.
    }
    const syncEvent = new CustomEvent(WORKSPACE_SYNC_EVENT, { cancelable: true });
    const handledByWorkspace = !window.dispatchEvent(syncEvent);
    if (!handledByWorkspace) {
      const demoIds = new Set(initialThreads.map((thread) => thread.id));
      for (const thread of threads) {
        if (demoIds.has(thread.id)) remove(thread.id);
      }
    }
  };

  return (
    <nav className="sidebar" aria-label="Threads">
      <div className="sidebar-header">
        <span className="wordmark" aria-label="Kavora workspace">
          <span className="monogram" aria-hidden="true">
            K
          </span>
          Kavora
        </span>
        <Tooltip label="Toggle sidebar · ⌘B">
          <Button className="icon" aria-label="Close sidebar" onClick={toggle}>
            <PanelLeftClose />
          </Button>
        </Tooltip>
      </div>
      <Button className="action sidebar-new-thread" onClick={newThread}>
        <Plus />
        New thread
      </Button>
      <Button className="action quiet" aria-label="Search threads" onClick={search}>
        <Search />
        Search threads...
      </Button>
      <details className="px-3 py-2 text-xs text-text-muted">
        <summary className="cursor-pointer rounded-md px-2 py-1.5 hover:bg-elevated hover:text-text">
          Explore studios
        </summary>
        <section aria-label="Studios" className="mt-1">
          <ul className="flex flex-col gap-0.5">
            {KAVORA_STUDIOS.map((studio) => (
              <li key={studio.href}>
                <Link
                  href={studio.href}
                  className="block truncate rounded-md px-2 py-1.5 no-underline transition-colors hover:bg-elevated hover:text-text"
                >
                  {studio.label}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      </details>
      <ScrollArea>
        {visibleThreads.length === 0 && <p className="empty">No conversations yet</p>}
        {(['Pinned', 'Today', 'Previous 7 Days'] as const).map((group) => {
          const items = visibleThreads.filter((t) => t.group === group);
          return items.length ? (
            <section key={group}>
              <h2 className="group-label">{group}</h2>
              {items.map((t) => (
                <div className={`row ${activeId === t.id ? 'active' : ''}`} key={t.id}>
                  <Button
                    className="row-button"
                    aria-current={activeId === t.id ? 'page' : undefined}
                    onClick={() => select(t.id)}
                  >
                    <span className="truncate">{t.title}</span>
                  </Button>
                  <DropdownMenu
                    trigger={
                      <Button className="icon row-menu" aria-label={`Options for ${t.title}`}>
                        <MoreHorizontal />
                      </Button>
                    }
                  >
                    <MenuItem onSelect={() => pin(t.id)}>
                      {t.group === 'Pinned' ? 'Unpin' : 'Pin'}
                    </MenuItem>
                    <MenuItem onSelect={() => rename(t)}>Rename</MenuItem>
                    <MenuItem onSelect={() => exportThread(t, 'markdown')}>
                      Export as Markdown (.md)
                    </MenuItem>
                    <MenuItem onSelect={() => exportThread(t, 'json')}>
                      Export as JSON (.json)
                    </MenuItem>
                    <MenuItem onSelect={() => remove(t.id)}>Delete</MenuItem>
                  </DropdownMenu>
                </div>
              ))}
            </section>
          ) : null;
        })}
      </ScrollArea>
      <div className="footer">
        <div className="flex items-center justify-between gap-2">
          <ThemeToggle setTheme={setTheme} />
          <Button className="quiet whitespace-nowrap" onClick={openSettings}>
            Settings
          </Button>
        </div>
        <details className="mt-2 text-xs text-text-muted">
          <summary className="cursor-pointer rounded-md px-2 py-1.5 hover:bg-elevated hover:text-text">
            More options
          </summary>
          <div className="mt-1 flex flex-col items-start gap-1">
            <Button className="quiet whitespace-nowrap" onClick={openShortcuts}>
              Shortcuts
            </Button>
            <Button className="quiet whitespace-nowrap" onClick={handleClearDemoThreads}>
              Clear demo threads
            </Button>
            <Button className="quiet whitespace-nowrap" onClick={reset}>
              Reset demo threads
            </Button>
          </div>
        </details>
      </div>
    </nav>
  );
}
