import { useState } from 'react';
import { Button, Dialog, Input } from '@/components/ui';
import type { Thread } from '@/types/workspace';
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
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const actions = [
    { id: 'new', title: 'New thread', run: newThread },
    { id: 'toggle', title: 'Toggle sidebar', run: toggle },
    { id: 'export-md', title: 'Export active thread as Markdown (.md)', run: onExportMarkdown },
    { id: 'export-json', title: 'Export active thread as JSON (.json)', run: onExportJson },
    { id: 'import', title: 'Import JSON Session', run: onImportSession },
    { id: 'settings', title: 'Settings', run: openSettings },
    { id: 'shortcuts', title: 'Keyboard shortcuts', run: openShortcuts },
    ...['Dark', 'Light', 'System'].map((theme) => ({
      id: theme,
      title: `Switch to ${theme} theme`,
      run: () => setTheme(theme.toLowerCase()),
    })),
    ...threads.map((t) => ({ id: t.id, title: t.title, run: () => select(t.id) })),
  ].filter((a) => a.title.toLowerCase().includes(query.toLowerCase()));
  const run = (action: (typeof actions)[number]) => {
    action.run();
    close();
  };
  return (
    <Dialog open={open} onOpenChange={close} title="Search workspace">
      <Input
        autoFocus
        aria-label="Search threads and actions"
        placeholder="Search threads and actions..."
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
        {actions.map((a, i) => (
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
        ))}
        {!actions.length && (
          <p className="empty" role="status">
            No matching threads or actions
          </p>
        )}
      </div>
    </Dialog>
  );
}
