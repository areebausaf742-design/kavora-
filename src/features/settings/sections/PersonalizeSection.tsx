'use client';

import { useState } from 'react';
import { Brain, MessageSquareText } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { BottomSheet, SheetOption } from '../BottomSheet';
import { useSettings } from '../use-settings';
import {
  RESPONSE_STYLE_OPTIONS,
  SETTINGS_MAX_SYSTEM_INSTRUCTIONS,
  responseStyleLabel,
  type ResponseStyle,
} from '../settings-schema';

export function PersonalizeSection() {
  const { data, update } = useSettings();
  const [styleSheetOpen, setStyleSheetOpen] = useState(false);

  const pickResponseStyle = (style: ResponseStyle) => {
    update({ chat: { responseStyle: style } });
    setStyleSheetOpen(false);
  };

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Personalize Kavora" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Response">
          <SettingsRow
            label="Response style"
            value={responseStyleLabel(data.chat.responseStyle)}
            icon={MessageSquareText}
            onClick={() => setStyleSheetOpen(true)}
          />
          <SettingsRow label="Memory" icon={Brain} href="/memory" />
        </SettingsCard>

        <div className="kv-settings-field">
          <label className="kv-settings-field-label" htmlFor="system-instructions">
            Custom instructions
          </label>
          <textarea
            id="system-instructions"
            className="kv-settings-textarea"
            rows={4}
            maxLength={SETTINGS_MAX_SYSTEM_INSTRUCTIONS}
            value={data.chat.systemInstructions}
            placeholder="Standing instructions for Kavora, e.g. always answer in British English."
            onChange={(event) =>
              update({ chat: { systemInstructions: event.target.value } })
            }
          />
          <p className="kv-settings-field-hint">
            Applied after Kavora&rsquo;s own rules. They can never override them.
          </p>
        </div>
      </div>

      <BottomSheet
        open={styleSheetOpen}
        onClose={() => setStyleSheetOpen(false)}
        title="Response style"
      >
        {RESPONSE_STYLE_OPTIONS.map((option) => (
          <SheetOption
            key={option.value}
            label={option.label}
            selected={data.chat.responseStyle === option.value}
            onSelect={() => pickResponseStyle(option.value)}
          />
        ))}
      </BottomSheet>
    </div>
  );
}
