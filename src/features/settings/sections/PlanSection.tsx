'use client';

import { MessagesSquare } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';
import { estimateMessagesTokens } from '@/lib/token-estimator';

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

export function PlanSection() {
  const usage = (() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      const snapshot = raw ? parseWorkspace(raw) : null;
      if (!snapshot) return { chats: 0, messages: 0, tokens: 0 };
      const allMessages = Object.values(snapshot.conversations).flat();
      return {
        chats: snapshot.threads.length,
        messages: allMessages.length,
        tokens: estimateMessagesTokens(allMessages),
      };
    } catch {
      return { chats: 0, messages: 0, tokens: 0 };
    }
  })();

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Plan and usage" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Plan">
          <SettingsRow label="Chats" value={formatCount(usage.chats)} icon={MessagesSquare} />
          <SettingsRow label="Messages" value={formatCount(usage.messages)} />
          <SettingsRow label="Estimated tokens" value={formatCount(usage.tokens)} />
        </SettingsCard>
        <p className="kv-settings-note">
          Usage reflects the chats stored on this device.
        </p>
      </div>
    </div>
  );
}
