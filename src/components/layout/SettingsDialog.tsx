'use client';
import { useRef } from 'react';
import { Button, Dialog } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import { MAX_SYSTEM_INSTRUCTIONS } from '@/lib/workspace-storage';
import type { WorkspaceSettings } from '@/types/workspace';

export function SettingsDialog({
  open,
  onOpenChange,
  settings,
  onChange,
  onExportAll,
  onImport,
  onReset,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: WorkspaceSettings;
  onChange: (patch: Partial<WorkspaceSettings>) => void;
  onExportAll: () => void;
  onImport: (file: File) => void;
  onReset: () => void;
}) {
  const fileInput = useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Settings"
      contentClassName="max-h-[80vh] overflow-y-auto rounded-2xl border border-[var(--hairline)] bg-[var(--elevated)] p-6! text-[var(--text)] shadow-[var(--shadow-lg)] [&>.dialog-title]:mb-2! [&>.dialog-title]:text-[var(--text)]! [&>.dialog-close]:text-[var(--text-muted)]!"
    >
      <div className="flex flex-col text-[var(--text)]">
        <section className="flex flex-col gap-2 border-b border-[var(--hairline)] py-3">
          <label className="text-sm font-medium text-[var(--text)]" htmlFor="system-instructions">
            Custom System Instructions for Kavora
          </label>
          <Textarea
            id="system-instructions"
            rows={3}
            maxLength={MAX_SYSTEM_INSTRUCTIONS}
            value={settings.systemInstructions}
            placeholder="Add standing instructions, e.g. always answer in British English."
            className="resize-none rounded-xl border border-[var(--hairline)] bg-[var(--surface)] text-sm text-[var(--text)] placeholder:text-[var(--text-muted)]"
            onChange={(e) => onChange({ systemInstructions: e.target.value })}
          />
        </section>

        <section className="flex items-center justify-between gap-4 border-b border-[var(--hairline)] py-3">
          <span className="text-sm font-medium text-[var(--text)]">Default Extended Thinking</span>
          <Button
            className={`relative! inline-flex! h-5! w-9! shrink-0! items-center! rounded-full! border! p-0.5! transition-colors! ${
              settings.defaultExtendedThinking
                ? 'border-[var(--text)]! bg-[var(--text)]!'
                : 'border-[var(--hairline)]! bg-[var(--surface)]!'
            }`}
            aria-label="Default Extended Thinking"
            aria-pressed={settings.defaultExtendedThinking}
            onClick={() => onChange({ defaultExtendedThinking: !settings.defaultExtendedThinking })}
          >
            <span
              aria-hidden="true"
              className={`block size-3.5 rounded-full transition-transform ${
                settings.defaultExtendedThinking
                  ? 'translate-x-4 bg-[var(--bg)]'
                  : 'translate-x-0 bg-[var(--text-muted)]'
              }`}
            />
          </Button>
        </section>

        <section className="flex items-center justify-between gap-4 border-b border-[var(--hairline)] py-3">
          <span className="text-sm font-medium text-[var(--text)]">Sessions</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="rounded-lg! border! border-[var(--hairline)]! bg-[var(--surface)]! px-3! py-1.5! text-xs! font-medium! text-[var(--text)]! transition-colors! hover:bg-[var(--hover)]!"
              onClick={onExportAll}
            >
              Export All Sessions (.json)
            </Button>
            <Button
              className="rounded-lg! border! border-[var(--hairline)]! bg-[var(--surface)]! px-3! py-1.5! text-xs! font-medium! text-[var(--text)]! transition-colors! hover:bg-[var(--hover)]!"
              onClick={() => fileInput.current?.click()}
            >
              Import JSON Session
            </Button>
            <input
              ref={fileInput}
              className="sr-only"
              type="file"
              tabIndex={-1}
              aria-label="Import sessions from file"
              accept=".json,application/json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) onImport(file);
              }}
            />
          </div>
        </section>

        <section className="flex items-center justify-between gap-4 pt-3">
          <span className="text-sm font-medium text-[var(--text)]">Workspace</span>
          <Button
            className="rounded-lg! border! border-[var(--hairline)]! bg-[var(--surface)]! px-3! py-1.5! text-xs! font-medium! text-[var(--text)]! transition-colors! hover:bg-[var(--hover)]!"
            onClick={onReset}
          >
            Reset Workspace
          </Button>
        </section>
      </div>
    </Dialog>
  );
}
