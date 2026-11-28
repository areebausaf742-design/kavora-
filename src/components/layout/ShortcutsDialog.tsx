'use client';
import { useMemo } from 'react';
import { Dialog } from '@/components/ui';
import {
  formatShortcutDisplay,
  isMacPlatform,
  SHORTCUT_REGISTRY,
  type ShortcutDefinition,
} from '@/hooks/use-shortcuts';

/** Registry-driven reference sheet for every Kavora keyboard shortcut. */
export function ShortcutsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const isMac = isMacPlatform();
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
      contentClassName="shortcuts-dialog"
    >
      {groups.map(([category, definitions]) => (
        <section key={category} className="shortcut-group">
          <h3 className="group-label">{category}</h3>
          <ul className="shortcut-list">
            {definitions.map((definition) => (
              <li key={definition.id} className="shortcut-row">
                <div className="shortcut-copy">
                  <span className="settings-label">{definition.title}</span>
                  <p className="settings-hint">{definition.description}</p>
                </div>
                <kbd>{formatShortcutDisplay(definition, isMac)}</kbd>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Dialog>
  );
}
