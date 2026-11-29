'use client';
import { memo } from 'react';
import Link from 'next/link';
import {
  Brain,
  GitCompare,
  Layers,
  MoreHorizontal,
  PanelLeftClose,
  Plus,
  Search,
  SunMoon,
  Workflow,
} from 'lucide-react';
import { Button, DropdownMenu, MenuItem, ScrollArea, Tooltip } from '@/components/ui';
import type { ExportFormat } from '@/lib/session-io';
import { isBrowserRuntime, isDemoThread } from '@/lib/workspace-storage';
import type { Thread } from '@/types/workspace';

const STUDIO_LINKS = [
  { href: '/compare', label: 'Compare', Icon: GitCompare },
  { href: '/workflows', label: 'Workflows', Icon: Workflow },
  { href: '/memory', label: 'Memory', Icon: Brain },
  { href: '/artifacts', label: 'Artifacts', Icon: Layers },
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

export const Sidebar = memo(function Sidebar({
  threads,
  activeId,
  toggle,
  newThread,
  search,
  select,
  pin,
  rename,
  remove,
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
  /** No longer rendered; kept optional so existing callers stay valid. */
  reset?: () => void;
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
      <ScrollArea>
        <section className="sidebar-studios mb-2" aria-label="Studios">
          <h2 className="group-label">Studios</h2>
          <div className="flex flex-col gap-0.5">
            {STUDIO_LINKS.map(({ href, label, Icon }) => (
              <Link
                key={href}
                href={href}
                className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm text-[var(--text)] no-underline transition-colors hover:bg-[var(--elevated)]"
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{label}</span>
              </Link>
            ))}
          </div>
        </section>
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
          <Button className="quiet whitespace-nowrap" onClick={openShortcuts}>
            Shortcuts
          </Button>
        </div>
      </div>
    </nav>
  );
});
