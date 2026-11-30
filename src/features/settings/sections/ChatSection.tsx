'use client';

import { BrainCircuit, Globe, Microscope } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { useSettings } from '../use-settings';

export function ChatSection() {
  const { data, update } = useSettings();

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Thinking and search" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Defaults">
          <SettingsRow
            label="Default extended thinking"
            icon={BrainCircuit}
            toggle={{
              checked: data.chat.defaultExtendedThinking,
              onChange: (checked) => update({ chat: { defaultExtendedThinking: checked } }),
            }}
          />
          <SettingsRow
            label="Default web search"
            icon={Globe}
            toggle={{
              checked: data.chat.webSearchDefault,
              onChange: (checked) => update({ chat: { webSearchDefault: checked } }),
            }}
          />
          <SettingsRow
            label="Default Deep Research"
            icon={Microscope}
            toggle={{
              checked: data.chat.deepResearchDefault,
              onChange: (checked) => update({ chat: { deepResearchDefault: checked } }),
            }}
          />
        </SettingsCard>
        <p className="kv-settings-note">
          These defaults apply to new chats. You can still change them per message in the composer.
        </p>
      </div>
    </div>
  );
}
