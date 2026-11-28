'use client';
import Link from 'next/link';
import {
  Activity,
  Brain,
  Columns2,
  FileCode2,
  Globe,
  Layers,
  MessageSquare,
  MoreHorizontal,
  Palette,
  PanelLeftClose,
  Plug,
  Plus,
  Search,
  ShieldCheck,
  Sparkles,
  SunMoon,
  Trash2,
} from 'lucide-react';
import { Button, DropdownMenu, MenuItem, ScrollArea, Tooltip } from '@/components/ui';
import {
  readProviderState,
  setCleanMode,
  WORKSPACE_SYNC_EVENT,
} from '@/features/providers/provider-store';
import { initialThreads } from '@/lib/mock-threads';
import type { ExportFormat } from '@/lib/session-io';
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

  const primaryStudios = [
    { label: 'Deep Research', href: '/research', icon: Globe },
    { label: 'Model Arena', href: '/compare', icon: Columns2 },
    { label: 'Workflows', href: '/workflows', icon: Layers },
    { label: 'Knowledge Vault', href: '/memory', icon: Brain },
    { label: 'AI Providers', href: '/providers', icon: Plug },
  ];
  const moreStudios = [
    { label: 'Workspace', href: '/', icon: MessageSquare },
    { label: 'Artifacts', href: '/artifacts', icon: FileCode2 },
    { label: 'Prompt Lab', href: '/prompts', icon: Sparkles },
    { label: 'Evaluations', href: '/evals', icon: ShieldCheck },
    { label: 'Analytics', href: '/analytics', icon: Activity },
    { label: 'Design System', href: '/design', icon: Palette },
  ];
  const studioLink = ({ label, href, icon: Icon }: (typeof primaryStudios)[number]) => (
    <li key={href}>
      <Link
        href={href}
        aria-label={KAVORA_STUDIOS.find((studio) => studio.href === href)?.label ?? label}
        className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-xs text-text-muted no-underline transition-colors hover:bg-elevated hover:text-text"
      >
        <Icon aria-hidden="true" className="size-4 shrink-0 text-accent" />
        <span className="min-w-0 truncate">{label}</span>
      </Link>
    </li>
  );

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
      <Button className="action quiet" aria-label="Search threads" onClick={search}>
        <Search />
        Search threads...<kbd>⌘K</kbd>
      </Button>
      <section aria-label="Studios" className="px-3 py-3">
        <h2 className="group-label">Studios</h2>
        <ul className="mt-2 flex flex-col gap-0.5">{primaryStudios.map(studioLink)}</ul>
        <details className="mt-1">
          <summary className="cursor-pointer rounded-md px-2 py-1.5 text-xs text-text-muted hover:bg-elevated hover:text-text">
            More studios
          </summary>
          <ul className="mt-1 flex flex-col gap-0.5">{moreStudios.map(studioLink)}</ul>
        </details>
      </section>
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
        <div className="grid grid-cols-2 gap-2">
          <Button
            className="flex items-center justify-between gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs text-text-muted hover:bg-elevated hover:text-text"
            onClick={openSettings}
          >
            Settings
            <kbd className="ml-auto rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-text-muted">
              ⌘,
            </kbd>
          </Button>
          <Button
            className="flex items-center justify-between gap-2 whitespace-nowrap rounded-md px-2.5 py-1.5 text-xs text-text-muted hover:bg-elevated hover:text-text"
            onClick={openShortcuts}
          >
            Shortcuts
            <kbd className="ml-auto rounded border border-border bg-surface px-1.5 py-0.5 font-mono text-xs text-text-muted">
              ⌘/
            </kbd>
          </Button>
        </div>
        <div className="flex items-center gap-2">
          <Button
            className="quiet flex items-center gap-1.5 whitespace-nowrap"
            onClick={handleClearDemoThreads}
          >
            <Trash2 aria-hidden="true" className="size-3.5" />
            Clear demo threads
          </Button>
          <Button className="quiet whitespace-nowrap" onClick={reset}>
            Reset demo threads
          </Button>
        </div>
      </div>
    </nav>
  );
}
