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
      contentClassName="max-h-[80vh] overflow-y-auto rounded-[var(--radius-lg)]! border! border-border/60! bg-elevated! p-6! shadow-[var(--shadow-lg)]! [&>.dialog-title]:mb-2!"
    >
      <div className="flex flex-col">
        <section className="flex flex-col gap-2 border-b border-border/60 py-3">
          <label className="text-sm font-medium text-foreground" htmlFor="system-instructions">
            Custom System Instructions for Kavora
          </label>
          <Textarea
            id="system-instructions"
            rows={3}
            maxLength={MAX_SYSTEM_INSTRUCTIONS}
            value={settings.systemInstructions}
            placeholder="Add standing instructions, e.g. always answer in British English."
            className="resize-none border-border/60 bg-background/60 text-sm text-foreground placeholder:text-muted-foreground"
            onChange={(e) => onChange({ systemInstructions: e.target.value })}
          />
        </section>

        <section className="flex items-center justify-between gap-4 border-b border-border/60 py-3">
          <span className="text-sm font-medium text-foreground">Default Extended Thinking</span>
          <Button
            className={`relative! inline-flex! h-5! w-9! shrink-0! items-center! rounded-full! border! p-0.5! transition-colors! ${
              settings.defaultExtendedThinking
                ? 'border-transparent! bg-primary!'
                : 'border-border/60! bg-surface!'
            }`}
            aria-label="Default Extended Thinking"
            aria-pressed={settings.defaultExtendedThinking}
            onClick={() => onChange({ defaultExtendedThinking: !settings.defaultExtendedThinking })}
          >
            <span
              aria-hidden="true"
              className={`block size-3.5 rounded-full transition-transform ${
                settings.defaultExtendedThinking
                  ? 'translate-x-4 bg-primary-foreground'
                  : 'translate-x-0 bg-muted-foreground'
              }`}
            />
          </Button>
        </section>

        <section className="flex items-center justify-between gap-4 border-b border-border/60 py-3">
          <span className="text-sm font-medium text-foreground">Sessions</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              className="rounded-[var(--radius-sm)]! border! border-border/60! bg-surface! px-3! py-1.5! text-xs! font-medium! text-foreground! transition-colors! hover:bg-background!"
              onClick={onExportAll}
            >
              Export All Sessions (.json)
            </Button>
            <Button
              className="rounded-[var(--radius-sm)]! border! border-border/60! bg-surface! px-3! py-1.5! text-xs! font-medium! text-foreground! transition-colors! hover:bg-background!"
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
          <span className="text-sm font-medium text-foreground">Workspace</span>
          <Button
            className="rounded-[var(--radius-sm)]! border! border-transparent! bg-transparent! px-3! py-1.5! text-xs! font-medium! text-danger! transition-colors! hover:bg-danger/10!"
            onClick={onReset}
          >
            Reset Workspace
          </Button>
        </section>
      </div>
    </Dialog>
  );
}
