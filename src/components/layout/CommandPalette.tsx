'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Search } from 'lucide-react';
import { Button, Dialog, Input } from '@/components/ui';
import type { Thread } from '@/types/workspace';
import { KAVORA_STUDIOS } from './Sidebar';

type PaletteSection = 'Actions' | 'Studios' | 'Appearance' | 'Threads';

type PaletteAction = {
  id: string;
  title: string;
  section: PaletteSection;
  href?: string;
  keywords?: string;
  run: () => void;
};

export function CommandPalette({
  open,
  close,
  threads,
  select,
  newThread,
  toggle,
  setTheme,
  onExportMarkdown,
  onExportJson,
  onImportSession,
  openSettings,
  openShortcuts,
  onNavigate,
}: {
  open: boolean;
  close: () => void;
  threads: Thread[];
  select: (id: string) => void;
  newThread: () => void;
  toggle: () => void;
  setTheme: (theme: string) => void;
  onExportMarkdown: () => void;
  onExportJson: () => void;
  onImportSession: () => void;
  openSettings: () => void;
  openShortcuts: () => void;
  onNavigate?: (href: string) => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const normalizedQuery = query.trim().toLowerCase();
  const allActions: PaletteAction[] = [
    { id: 'new', title: 'New thread', section: 'Actions', run: newThread },
    { id: 'toggle', title: 'Toggle sidebar', section: 'Actions', run: toggle },
    {
      id: 'export-md',
      title: 'Export active thread as Markdown (.md)',
      section: 'Actions',
      run: onExportMarkdown,
    },
    {
      id: 'export-json',
      title: 'Export active thread as JSON (.json)',
      section: 'Actions',
      run: onExportJson,
    },
    { id: 'import', title: 'Import JSON Session', section: 'Actions', run: onImportSession },
    { id: 'settings', title: 'Settings', section: 'Actions', run: openSettings },
    { id: 'shortcuts', title: 'Keyboard shortcuts', section: 'Actions', run: openShortcuts },
    ...KAVORA_STUDIOS.map((studio) => ({
      id: `studio-${studio.id}`,
      title: `Open ${studio.label}`,
      section: 'Studios' as const,
      href: studio.href,
      keywords: `${studio.label} ${studio.href} studio`,
      run: () => {
        if (onNavigate) {
          onNavigate(studio.href);
          return;
        }
        const anchor = document.getElementById(`command-studio-${studio.id}`);
        if (anchor instanceof HTMLAnchorElement) {
          anchor.click();
        }
      },
    })),
    ...['Dark', 'Light', 'System'].map((theme) => ({
      id: theme,
      title: `Switch to ${theme} theme`,
      section: 'Appearance' as const,
      run: () => setTheme(theme.toLowerCase()),
    })),
    ...threads.map((t) => ({
      id: t.id,
      title: t.title,
      section: 'Threads' as const,
      run: () => select(t.id),
    })),
  ];
  const actions = allActions.filter((action) => {
    if (!normalizedQuery) return true;
    return `${action.title} ${action.keywords ?? ''}`.toLowerCase().includes(normalizedQuery);
  });

  const groupedActions: Array<{
    section: PaletteSection;
    items: Array<{ action: PaletteAction; flatIndex: number }>;
  }> = [];
  actions.forEach((action, flatIndex) => {
    const last = groupedActions[groupedActions.length - 1];
    if (last && last.section === action.section) {
      last.items.push({ action, flatIndex });
    } else {
      groupedActions.push({ section: action.section, items: [{ action, flatIndex }] });
    }
  });

  const run = (action: PaletteAction) => {
    if (action.href && !onNavigate) {
      action.run();
      return;
    }
    action.run();
    close();
  };

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Search workspace"
      contentClassName="overflow-hidden! rounded-[var(--radius-lg)]! border! border-border/60! bg-elevated! p-0! shadow-[var(--shadow-lg)]! [&>.dialog-title]:sr-only! [&>.dialog-close]:top-3! [&>.dialog-close]:right-3! [&>.dialog-close]:text-muted-foreground!"
    >
      <div className="flex items-center gap-3 border-b border-border/50 px-4 py-3 pr-11">
        <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Input
          autoFocus
          aria-label="Search threads and actions"
          placeholder="Search threads, studios, and actions..."
          value={query}
          role="combobox"
          aria-expanded={true}
          aria-controls="command-results"
          aria-activedescendant={actions[index] ? `command-${actions[index].id}` : undefined}
          className="h-auto! w-full! rounded-none! border-0! bg-transparent! p-0! text-sm! text-foreground! shadow-none! placeholder:text-muted-foreground! focus-visible:outline-none! focus-visible:shadow-none!"
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              setIndex((i) =>
                actions.length
                  ? (i + (e.key === 'ArrowDown' ? 1 : -1) + actions.length) % actions.length
                  : 0,
              );
            }
            if (e.key === 'Enter' && actions[index]) {
              e.preventDefault();
              run(actions[index]);
            }
          }}
        />
      </div>
      <div
        className="max-h-[var(--palette-height)] overflow-y-auto p-2"
        id="command-results"
        role="listbox"
        aria-label="Search results"
      >
        {groupedActions.map((group) => (
          <div
            key={group.section}
            role="group"
            aria-labelledby={`command-group-${group.section.toLowerCase()}`}
            className="mb-1.5 last:mb-0"
          >
            <p
              id={`command-group-${group.section.toLowerCase()}`}
              className="px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted-foreground"
            >
              {group.section}
            </p>
            {group.items.map(({ action: a, flatIndex }) =>
              a.href ? (
                <Link
                  role="option"
                  aria-selected={index === flatIndex}
                  id={`command-${a.id}`}
                  key={a.id}
                  href={a.href}
                  className="flex w-full items-center rounded-[var(--radius-sm)] px-2.5 py-2 text-left text-sm text-foreground no-underline transition-colors hover:bg-foreground/5 aria-selected:bg-foreground/10"
                  onClick={() => {
                    onNavigate?.(a.href!);
                    close();
                  }}
                >
                  <span className="truncate">{a.title}</span>
                </Link>
              ) : (
                <Button
                  role="option"
                  aria-selected={index === flatIndex}
                  id={`command-${a.id}`}
                  key={a.id}
                  className="flex! w-full! items-center! justify-start! rounded-[var(--radius-sm)]! border-0! bg-transparent! px-2.5! py-2! text-left! text-sm! font-normal! text-foreground! transition-colors! hover:bg-foreground/5! aria-selected:bg-foreground/10!"
                  onClick={() => run(a)}
                >
                  <span className="truncate">{a.title}</span>
                </Button>
              ),
            )}
          </div>
        ))}
        {!actions.length && (
          <p className="py-8 text-center text-sm text-muted-foreground" role="status">
            No matching threads or actions
          </p>
        )}
      </div>
    </Dialog>
  );
}
