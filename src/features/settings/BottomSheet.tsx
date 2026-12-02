'use client';

import { useEffect, useRef, type ReactNode } from 'react';
import { Check } from 'lucide-react';

/**
 * Bottom sheet for select pickers and confirmations: 24px top radius,
 * 36x4 drag handle, 52px option rows with a 20px check on the selected row.
 *
 * Picker sheets render `SheetOption` radios, which must live inside a
 * labelled `radiogroup` to be announced and navigable by assistive tech;
 * pass `listRole="radiogroup"` for those. Confirmation sheets keep the
 * default (no group role) because their children are plain buttons.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  children,
  listRole,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  /** Set to "radiogroup" for sheets whose children are SheetOption radios. */
  listRole?: 'radiogroup';
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const sheet = sheetRef.current;
    const focusable = () => Array.from(sheet?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], input, textarea, [tabindex="0"]') ?? []);
    (focusable()[0] ?? sheet)?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
      if (event.key === 'Tab') {
        const items = focusable();
        if (!items.length) { event.preventDefault(); sheet?.focus(); return; }
        if (event.shiftKey && document.activeElement === items[0]) { event.preventDefault(); items[items.length - 1].focus(); }
        else if (!event.shiftKey && document.activeElement === items[items.length - 1]) { event.preventDefault(); items[0].focus(); }
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', onKeyDown); previous?.focus(); };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="kv-settings-sheet-root">
      <button
        type="button"
        className="kv-settings-sheet-scrim"
        aria-label="Close"
        onClick={onClose}
      />
      <div ref={sheetRef} tabIndex={-1} className="kv-settings-sheet" role="dialog" aria-modal="true" aria-label={title}>
        <div className="kv-settings-sheet-handle" aria-hidden="true" />
        <h2 className="kv-settings-sheet-title">{title}</h2>
        <div
          role={listRole}
          aria-label={listRole ? title : undefined}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

export function SheetOption({
  label,
  selected,
  onSelect,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      className="kv-settings-sheet-option"
      onClick={onSelect}
    >
      <span>{label}</span>
      {selected ? (
        // Decorative: the selection state is already announced through
        // aria-checked, and a label here would pollute the option's accessible
        // name (e.g. "System Selected" instead of "System").
        <Check className="kv-settings-sheet-check" strokeWidth={2} aria-hidden="true" />
      ) : null}
    </button>
  );
}
