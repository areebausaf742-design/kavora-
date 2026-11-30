'use client';

import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { DeleteAllChats } from './DeleteAllChats';

export function PrivacySection() {
  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Privacy" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Your data">
          <p className="kv-settings-copy">
            Chats are stored on this device and may be synchronized to the workspace backend.
            When signed in, settings sync to your account. Use Data controls to delete your chats.
          </p>
        </SettingsCard>
        <SettingsCard label="Danger zone">
          <DeleteAllChats />
        </SettingsCard>
      </div>
    </div>
  );
}
