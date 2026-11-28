'use client';
import { useState } from 'react';
import Link from 'next/link';
import { Button, Dialog, Input } from '@/components/ui';
import type { Thread } from '@/types/workspace';
import { KAVORA_STUDIOS } from './Sidebar';

type PaletteAction = {
  id: string;
  title: string;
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
    { id: 'new', title: 'New thread', run: newThread },
    { id: 'toggle', title: 'Toggle sidebar', run: toggle },
    { id: 'export-md', title: 'Export active thread as Markdown (.md)', run: onExportMarkdown },
    { id: 'export-json', title: 'Export active thread as JSON (.json)', run: onExportJson },
    { id: 'import', title: 'Import JSON Session', run: onImportSession },
    { id: 'settings', title: 'Settings', run: openSettings },
    { id: 'shortcuts', title: 'Keyboard shortcuts', run: openShortcuts },
    ...KAVORA_STUDIOS.map((studio) => ({
      id: `studio-${studio.id}`,
      title: `Open ${studio.label}`,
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
      run: () => setTheme(theme.toLowerCase()),
    })),
    ...threads.map((t) => ({ id: t.id, title: t.title, run: () => select(t.id) })),
  ];
  const actions = allActions.filter((action) => {
    if (!normalizedQuery) return true;
    return `${action.title} ${action.keywords ?? ''}`.toLowerCase().includes(normalizedQuery);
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
    <Dialog open={open} onOpenChange={close} title="Search workspace">
      <Input
        autoFocus
        aria-label="Search threads and actions"
        placeholder="Search threads, studios, and actions..."
        value={query}
        role="combobox"
        aria-expanded={true}
        aria-controls="command-results"
        aria-activedescendant={actions[index] ? `command-${actions[index].id}` : undefined}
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
      <div className="results" id="command-results" role="listbox" aria-label="Search results">
        {actions.map((a, i) =>
          a.href ? (
            <Link
              role="option"
              aria-selected={index === i}
              id={`command-${a.id}`}
              key={a.id}
              href={a.href}
              className="result flex items-center justify-between gap-2 text-foreground no-underline hover:bg-elevated"
              onClick={() => {
                onNavigate?.(a.href!);
                close();
              }}
            >
              <span>{a.title}</span>
              <span className="font-mono text-xs text-muted-foreground">{a.href}</span>
            </Link>
          ) : (
            <Button
              role="option"
              aria-selected={index === i}
              id={`command-${a.id}`}
              key={a.id}
              className="result"
              onClick={() => run(a)}
            >
              {a.title}
            </Button>
          ),
        )}
        {!actions.length && (
          <p className="empty" role="status">
            No matching threads or actions
          </p>
        )}
      </div>
    </Dialog>
  );
}
