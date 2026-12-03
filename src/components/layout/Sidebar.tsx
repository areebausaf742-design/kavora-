'use client';
import Link from 'next/link';
import { memo } from 'react';
import {
  BookOpen,
  Layers,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Plus,
  Search,
  Settings,
  SunMoon,
} from 'lucide-react';
import { Button, DropdownMenu, MenuItem, ScrollArea, Tooltip } from '@/components/ui';
import { isBrowserRuntime, isDemoThread } from '@/lib/workspace-storage';
import { THEME_OPTIONS, type ThemePreference } from '@/features/settings/settings-schema';
import type { Thread } from '@/types/workspace';
import { Brand } from './Brand';

const WORKSPACE_LINKS = [
  { href: '/providers', label: 'Providers', icon: Plug },
  { href: '/memory', label: 'Memory', icon: BookOpen },
  { href: '/artifacts', label: 'Artifacts', icon: Layers },
] as const;

export function ThemeToggle({ setTheme }: { setTheme: (theme: ThemePreference) => void }) {
  return (
    <DropdownMenu
      trigger={
        <Button className="icon kv-icon-button" aria-label="Change theme">
          <SunMoon className="h-4 w-4 shrink-0" aria-hidden="true" />
        </Button>
      }
    >
      {THEME_OPTIONS.map((option) => (
        <MenuItem key={option.value} onSelect={() => setTheme(option.value)}>
          {option.label}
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
  openSettings,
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
  setTheme: (theme: ThemePreference) => void;
  openSettings: () => void;
  /** Shortcuts stay reachable via the palette and the global shortcut. */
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
      className={`sidebar kv-sidebar flex h-full flex-col border-r border-[var(--hairline)] bg-[var(--surface)] text-[var(--text)] ${
        collapsed
          ? 'is-collapsed w-[var(--sidebar-rail-width)] items-center'
          : 'w-[var(--sidebar-width)]'
      }`}
      data-collapsed={collapsed ? 'true' : 'false'}
      aria-label="Threads"
    >
      <div
        className={`sidebar-header flex items-center ${
          collapsed ? 'w-full justify-center' : 'justify-between'
        }`}
      >
        {collapsed ? null : <Brand />}
        <Tooltip label="Toggle sidebar · ⌘B">
          <Button
            className="icon kv-icon-button flex items-center justify-center"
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

      <div className="kv-sidebar-primary">
        <Button
          className="action sidebar-new-thread flex items-center"
          aria-label="New thread"
          onClick={newThread}
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className={collapsed ? 'sr-only' : 'truncate'}>New chat</span>
          {!collapsed && (
            <kbd className="kv-key-hint" aria-hidden="true">
              ⌘N
            </kbd>
          )}
        </Button>
        <Button
          className="action quiet flex items-center"
          aria-label="Search threads"
          onClick={search}
        >
          <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className={collapsed ? 'sr-only' : 'truncate'}>Search chats</span>
          {!collapsed && (
            <kbd className="kv-key-hint" aria-hidden="true">
              ⌘K
            </kbd>
          )}
        </Button>
      </div>

      <div className="kv-sidebar-links" aria-label="Workspace tools">
        {!collapsed && <h2 className="group-label kv-caption">Workspace</h2>}
        {WORKSPACE_LINKS.map(({ href, label, icon: Icon }) => (
          <Link
            key={href}
            href={href}
            className="action kv-sidebar-link"
            aria-label={label}
            title={label}
          >
            <Icon aria-hidden="true" />
            <span className={collapsed ? 'sr-only' : 'truncate'}>{label}</span>
          </Link>
        ))}
      </div>

      <ScrollArea>
        {!collapsed && <h2 className="group-label kv-caption kv-recents-label">Recent chats</h2>}
        {!collapsed && visibleThreads.length === 0 && (
          <div className="empty">
            <p>No conversations yet</p>
            <span>Your recent chats will appear here.</span>
          </div>
        )}
        {!collapsed &&
          (['Pinned', 'Today', 'Previous 7 Days'] as const).map((group) => {
            const items = visibleThreads.filter((t) => t.group === group);
            return items.length ? (
              <section key={group}>
                <h2 className="group-label kv-caption">{group}</h2>
                {items.map((t) => (
                  <div
                    className={`row flex items-center rounded-lg transition-colors ${
                      activeId === t.id
                        ? 'active bg-[var(--active)] text-[var(--text)]'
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
                        <Button
                          className="icon kv-icon-button row-menu"
                          aria-label={`Options for ${t.title}`}
                        >
                          <MoreHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
                        </Button>
                      }
                    >
                      <MenuItem onSelect={() => pin(t.id)}>
                        {t.group === 'Pinned' ? 'Unpin' : 'Pin'}
                      </MenuItem>
                      <MenuItem onSelect={() => rename(t)}>Rename</MenuItem>
                      <MenuItem onSelect={() => remove(t.id)}>Delete</MenuItem>
                    </DropdownMenu>
                  </div>
                ))}
              </section>
            ) : null;
          })}
      </ScrollArea>

      <div className="footer">
        <Button className="footer-settings" aria-label="Settings" onClick={openSettings}>
          <Settings className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className={collapsed ? 'sr-only' : ''}>Settings</span>
        </Button>
        <ThemeToggle setTheme={setTheme} />
      </div>
    </nav>
  );
});
