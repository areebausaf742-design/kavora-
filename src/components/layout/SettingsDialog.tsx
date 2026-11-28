'use client';
import { useRef } from 'react';
import { Sparkles } from 'lucide-react';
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
      contentClassName="settings-dialog"
    >
      <section className="settings-section">
        <label className="settings-label" htmlFor="system-instructions">
          Custom System Instructions for Kavora
        </label>
        <Textarea
          id="system-instructions"
          maxLength={MAX_SYSTEM_INSTRUCTIONS}
          value={settings.systemInstructions}
          placeholder="Add standing instructions, e.g. always answer in British English."
          onChange={(e) => onChange({ systemInstructions: e.target.value })}
        />
        <p className="settings-hint">
          Sent as client context with every live request. The server-owned Kavora prompt stays in
          control.
        </p>
      </section>

      <section className="settings-section settings-row">
        <div>
          <span className="settings-label">Default Extended Thinking</span>
          <p className="settings-hint">Start new replies with extended reasoning enabled.</p>
        </div>
        <Button
          className="composer-pill"
          aria-label="Default Extended Thinking"
          aria-pressed={settings.defaultExtendedThinking}
          onClick={() => onChange({ defaultExtendedThinking: !settings.defaultExtendedThinking })}
        >
          <Sparkles />
          <span>{settings.defaultExtendedThinking ? 'On' : 'Off'}</span>
        </Button>
      </section>

      <section className="settings-section">
        <span className="settings-label">Sessions</span>
        <div className="settings-actions">
          <Button className="action" onClick={onExportAll}>
            Export All Sessions (.json)
          </Button>
          <Button className="action" onClick={() => fileInput.current?.click()}>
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
        <p className="settings-hint">
          Back up every thread as one JSON file, or restore sessions exported from Kavora.
        </p>
      </section>

      <section className="settings-section">
        <span className="settings-label">Workspace</span>
        <Button className="action danger-action" onClick={onReset}>
          Reset Workspace
        </Button>
        <p className="settings-hint">
          Restores the demo threads, clears local conversations, and resets these settings.
        </p>
      </section>
    </Dialog>
  );
}
