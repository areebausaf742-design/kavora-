'use client';

import { useState } from 'react';
import { Keyboard } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { ShortcutsDialog } from '@/components/layout/ShortcutsDialog';
import { useShortcuts } from '@/hooks/use-shortcuts';

export function AboutSection({ version }: { version: string }) {
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  useShortcuts({
    'shortcuts-dialog': () => setShortcutsOpen((open) => !open),
  });

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="About and help" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="About">
          <SettingsRow label="Version" value={version} />
          <SettingsRow
            label="Keyboard shortcuts"
            icon={Keyboard}
            onClick={() => setShortcutsOpen(true)}
          />
        </SettingsCard>
        <p className="kv-settings-note">
          Kavora is a focused workspace for live chat and web search. Press Command K anywhere to
          search your chats and run commands.
        </p>
      </div>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </div>
  );
}
