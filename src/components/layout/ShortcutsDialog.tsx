'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { Dialog } from '@/components/ui';
import {
  formatShortcutDisplay,
  isMacPlatform,
  SHORTCUT_REGISTRY,
  type ShortcutDefinition,
} from '@/hooks/use-shortcuts';

const emptySubscribe = () => () => {};

/** Registry-driven reference sheet for every Kavora keyboard shortcut. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const isMac = useSyncExternalStore(emptySubscribe, isMacPlatform, () => false);

  const groups = useMemo(() => {
    const byCategory = new Map<string, ShortcutDefinition[]>();
    for (const definition of SHORTCUT_REGISTRY) {
      const entries = byCategory.get(definition.category) ?? [];
      entries.push(definition);
      byCategory.set(definition.category, entries);
    }
    return [...byCategory.entries()];
  }, []);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Keyboard shortcuts"
      contentClassName="kv-shortcuts-dialog"
    >
      <div className="flex max-h-[70vh] flex-col gap-5 overflow-y-auto pr-1">
        {groups.map(([category, definitions]) => (
          <section key={category} className="flex flex-col gap-2">
            <h3 className="text-xs font-medium text-muted-foreground">{category}</h3>
            <ul className="m-0 list-none divide-y divide-border/60 border-t border-border/60 p-0">
              {definitions.map((definition) => (
                <li
                  key={definition.id}
                  className="flex items-center justify-between gap-4 py-3 text-left"
                >
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium text-foreground">
                      {definition.title}
                    </span>
                    <p className="m-0 text-xs text-muted-foreground">
                      {definition.description}
                    </p>
                  </div>
                  <kbd className="shrink-0 rounded-[var(--radius-sm)] border border-border/60 bg-background px-2 py-1 font-mono text-xs text-muted-foreground">
                    {formatShortcutDisplay(definition, isMac)}
                  </kbd>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Dialog>
  );
}
