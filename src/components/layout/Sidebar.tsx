'use client';
import { memo } from 'react';
import Link from 'next/link';
import {
  Brain,
  GitCompare,
  Keyboard,
  Layers,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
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
        <Button className="icon" aria-label="Change theme">
          <SunMoon className="h-4 w-4 shrink-0" aria-hidden="true" />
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
  collapsed = false,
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
  collapsed?: boolean;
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
    <nav
      className={`sidebar flex h-full flex-col border-r border-[var(--hairline)] bg-[var(--surface)] text-[var(--text)] ${
        collapsed ? 'is-collapsed w-14 items-center px-1.5' : 'w-[var(--sidebar-width)]'
      }`}
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label="Threads"
    >
      <div
        className={`sidebar-header flex items-center border-b border-[var(--hairline)] ${
          collapsed ? 'w-full justify-center py-2' : 'justify-between'
        }`}
      >
        <span className={`wordmark ${collapsed ? 'sr-only' : ''}`} aria-label="Kavora workspace">
          <span className="monogram" aria-hidden="true">
            K
          </span>
          Kavora
        </span>
        <Tooltip label="Toggle sidebar · ⌘B">
          <Button
            className="icon flex items-center justify-center"
            aria-label={collapsed ? 'Expand sidebar' : 'Close sidebar'}
            onClick={toggle}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
          </Button>
        </Tooltip>
      </div>
      <Button
        className={`action sidebar-new-thread flex items-center ${
          collapsed ? 'w-9 justify-center px-0' : 'gap-2'
        }`}
        aria-label="New thread"
        onClick={newThread}
      >
        <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className={collapsed ? 'sr-only' : 'truncate'}>New thread</span>
      </Button>
      <Button
        className={`action quiet flex items-center ${
          collapsed ? 'w-9 justify-center px-0' : 'gap-2'
        }`}
        aria-label="Search threads"
        onClick={search}
      >
        <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className={collapsed ? 'sr-only' : 'truncate'}>Search threads...</span>
      </Button>
      <ScrollArea>
        <section className="sidebar-studios mb-2" aria-label="Studios">
          <h2 className={`group-label ${collapsed ? 'sr-only' : ''}`}>Studios</h2>
          <div className={`flex flex-col gap-0.5 ${collapsed ? 'items-center' : ''}`}>
            {STUDIO_LINKS.map(({ href, label, Icon }) => (
              <Link
                key={href}
                href={href}
                aria-label={collapsed ? label : undefined}
                title={collapsed ? label : undefined}
                className={`flex items-center rounded-lg text-sm text-[var(--text)] no-underline transition-colors hover:bg-[var(--elevated)] ${
                  collapsed ? 'h-9 w-9 justify-center p-0' : 'w-full gap-2 px-2.5 py-1.5'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className={collapsed ? 'sr-only' : 'truncate'}>{label}</span>
              </Link>
            ))}
          </div>
        </section>
        {!collapsed && visibleThreads.length === 0 && <p className="empty">No conversations yet</p>}
        {!collapsed &&
          (['Pinned', 'Today', 'Previous 7 Days'] as const).map((group) => {
            const items = visibleThreads.filter((t) => t.group === group);
            return items.length ? (
              <section key={group}>
                <h2 className="group-label">{group}</h2>
                {items.map((t) => (
                  <div
                    className={`row flex items-center rounded-lg transition-colors ${
                      activeId === t.id
                        ? 'active bg-[var(--elevated)] text-[var(--text)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--hover)] hover:text-[var(--text)]'
                    }`}
                    key={t.id}
                  >
                    <Button
                      className="row-button bg-transparent! text-inherit!"
                      aria-current={activeId === t.id ? 'page' : undefined}
                      onClick={() => select(t.id)}
                    >
                      <span className="truncate">{t.title}</span>
                    </Button>
                    <DropdownMenu
                      trigger={
                        <Button className="icon row-menu" aria-label={`Options for ${t.title}`}>
                          <MoreHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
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
      <div className="footer border-t border-[var(--hairline)]">
        <div
          className={`flex items-center gap-2 ${
            collapsed ? 'flex-col justify-center' : 'justify-between'
          }`}
        >
          <ThemeToggle setTheme={setTheme} />
          <Button
            className={`quiet flex items-center whitespace-nowrap ${
              collapsed ? 'icon justify-center' : 'gap-1.5'
            }`}
            aria-label={collapsed ? 'Settings' : undefined}
            onClick={openSettings}
          >
            <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className={collapsed ? 'sr-only' : ''}>Settings</span>
          </Button>
          <Button
            className={`quiet flex items-center whitespace-nowrap ${
              collapsed ? 'icon justify-center' : 'gap-1.5'
            }`}
            aria-label={collapsed ? 'Shortcuts' : undefined}
            onClick={openShortcuts}
          >
            <Keyboard className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className={collapsed ? 'sr-only' : ''}>Shortcuts</span>
          </Button>
        </div>
      </div>
    </nav>
  );
});
