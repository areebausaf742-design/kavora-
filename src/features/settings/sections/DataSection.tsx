'use client';

import { Download } from 'lucide-react';
import { toast } from 'sonner';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { DeleteAllChats } from './DeleteAllChats';
import { exportActiveChatMarkdown } from '../data-actions';

export function DataSection() {
  const exportChat = () => {
    if (exportActiveChatMarkdown()) {
      toast.success('Chat exported as Markdown');
    } else {
      toast.error('No chats to export yet.');
    }
  };

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Data controls" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Data">
          <SettingsRow label="Export chat as Markdown" icon={Download} onClick={exportChat} />
          <DeleteAllChats />
        </SettingsCard>
        <p className="kv-settings-note">
          Export downloads the current chat as a Markdown file. Delete all chats removes every chat
          from this device and the server.
        </p>
      </div>
    </div>
  );
}
