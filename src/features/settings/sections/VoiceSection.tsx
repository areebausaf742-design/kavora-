import { Mic } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';

export function VoiceSection() {
  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Voice" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Voice">
          <p className="kv-settings-copy">
            Use the microphone in the chat composer to start a voice conversation. Microphone
            permission and a configured live voice service are required.
          </p>
          <SettingsRow label="Open chat" icon={Mic} href="/" />
        </SettingsCard>
      </div>
    </div>
  );
}
