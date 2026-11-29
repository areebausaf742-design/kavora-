'use client';
import { useRef } from 'react';
import Link from 'next/link';
import { Brain, KeyRound, Layers } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Dialog } from '@/components/ui';
import { Textarea } from '@/components/ui/textarea';
import {
  readProviderState,
  saveProviderState,
  WORKSPACE_SYNC_EVENT,
} from '@/features/providers/provider-store';
import { MAX_SYSTEM_INSTRUCTIONS } from '@/lib/workspace-storage';
import type { WorkspaceSettings } from '@/types/workspace';

const WORKSPACE_PAGES = [
  { href: '/memory', label: 'Memory', Icon: Brain },
  { href: '/artifacts', label: 'Artifacts', Icon: Layers },
  { href: '/providers', label: 'Providers', Icon: KeyRound },
] as const;

/** Removes provider keys persisted in this browser (saved and session-scoped). */
function clearSavedProviderKeys() {
  const state = readProviderState(localStorage);
  saveProviderState(localStorage, { ...state, keys: {}, rememberKeys: {} });
  window.dispatchEvent(new Event(WORKSPACE_SYNC_EVENT));
}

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
        <section className="kv-settings-row flex-col items-stretch! gap-2">
          <label className="kv-settings-label" htmlFor="system-instructions">
            Custom System Instructions for Kavora
          </label>
          <Textarea
            id="system-instructions"
            rows={3}
            maxLength={MAX_SYSTEM_INSTRUCTIONS}
            value={settings.systemInstructions}
            placeholder="Add standing instructions, e.g. always answer in British English."
            className="resize-none rounded-lg border border-[var(--hairline)] bg-[var(--surface)] text-sm text-[var(--text)] placeholder:text-[var(--text-muted)]"
            onChange={(e) => onChange({ systemInstructions: e.target.value })}
          />
        </section>

        <section className="kv-settings-row">
          <span className="kv-settings-label">Default Extended Thinking</span>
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

        <section className="kv-settings-row">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="kv-settings-label">Saved API keys</span>
            <p className="kv-settings-hint">Provider keys stored in this browser.</p>
          </div>
          <Button
            className="kv-settings-button"
            onClick={() => {
              try {
                clearSavedProviderKeys();
                toast.success('Saved API keys cleared');
              } catch {
                toast.error('Could not clear saved API keys.');
              }
            }}
          >
            Clear
          </Button>
        </section>

        <section className="kv-settings-row">
          <span className="kv-settings-label">Sessions</span>
          <div className="flex flex-wrap items-center gap-2">
            <Button className="kv-settings-button" onClick={onExportAll}>
              Export All Sessions (.json)
            </Button>
            <Button className="kv-settings-button" onClick={() => fileInput.current?.click()}>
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

        <section className="kv-settings-row flex-col items-stretch! gap-1">
          <span className="kv-settings-label">Pages</span>
          <nav aria-label="Workspace pages" className="flex flex-col">
            {WORKSPACE_PAGES.map(({ href, label, Icon }) => (
              <Link key={href} href={href} className="kv-settings-link" onClick={() => onOpenChange(false)}>
                <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span>{label}</span>
              </Link>
            ))}
          </nav>
        </section>

        <section className="kv-settings-row">
          <span className="kv-settings-label">Workspace</span>
          <Button className="kv-settings-button" onClick={onReset}>
            Reset Workspace
          </Button>
        </section>
      </div>
    </Dialog>
  );
}
