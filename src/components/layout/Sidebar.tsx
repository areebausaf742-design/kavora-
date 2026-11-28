import { MoreHorizontal, PanelLeftClose, Plus, Search, SunMoon } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, ScrollArea, Tooltip } from '@/components/ui';
import type { ExportFormat } from '@/lib/session-io';
import type { Thread } from '@/types/workspace';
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
  setTheme: (theme: string) => void;
  exportThread: (thread: Thread, format: ExportFormat) => void;
  openSettings: () => void;
  openShortcuts: () => void;
}) {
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
        New thread<kbd>⌘N</kbd>
      </Button>
      <Button className="action quiet" onClick={search}>
        <Search />
        Search threads...<kbd>⌘K</kbd>
      </Button>
      <ScrollArea>
        {threads.length === 0 && <p className="empty">No conversations yet</p>}
        {(['Pinned', 'Today', 'Previous 7 Days'] as const).map((group) => {
          const items = threads.filter((t) => t.group === group);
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
        <ThemeToggle setTheme={setTheme} />
        <Button className="quiet" onClick={openSettings}>
          Settings<kbd>⌘,</kbd>
        </Button>
        <Button className="quiet" onClick={openShortcuts}>
          Shortcuts<kbd>⌘/</kbd>
        </Button>
        <Button className="quiet" onClick={reset}>
          Reset demo threads
        </Button>
      </div>
    </nav>
  );
}
