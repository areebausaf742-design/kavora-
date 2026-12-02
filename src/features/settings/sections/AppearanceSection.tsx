'use client';

import { useState } from 'react';
import { Palette, Type } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { BottomSheet, SheetOption } from '../BottomSheet';
import { useThemePreference } from '../use-theme-preference';
import {
  TEXT_SIZE_OPTIONS,
  THEME_OPTIONS,
  textSizeLabel,
  themeLabel,
  type TextSizePreference,
  type ThemePreference,
} from '../settings-schema';

export function AppearanceSection() {
  const { data, update, setThemePreference } = useThemePreference();
  const [sheet, setSheet] = useState<'theme' | 'textSize' | null>(null);

  const pickTheme = (theme: ThemePreference) => {
    setThemePreference(theme);
    setSheet(null);
  };
  const pickTextSize = (textSize: TextSizePreference) => {
    update({ appearance: { textSize } });
    setSheet(null);
  };

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Appearance" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label="Appearance">
          <SettingsRow
            label="Theme"
            value={themeLabel(data.appearance.theme)}
            icon={Palette}
            onClick={() => setSheet('theme')}
          />
          <SettingsRow
            label="Text size"
            value={textSizeLabel(data.appearance.textSize)}
            icon={Type}
            onClick={() => setSheet('textSize')}
          />
        </SettingsCard>
      </div>

      <BottomSheet
        open={sheet === 'theme'}
        onClose={() => setSheet(null)}
        title="Theme"
        listRole="radiogroup"
      >
        {THEME_OPTIONS.map((option) => (
          <SheetOption
            key={option.value}
            label={option.label}
            selected={data.appearance.theme === option.value}
            onSelect={() => pickTheme(option.value)}
          />
        ))}
      </BottomSheet>
      <BottomSheet
        open={sheet === 'textSize'}
        onClose={() => setSheet(null)}
        title="Text size"
        listRole="radiogroup"
      >
        {TEXT_SIZE_OPTIONS.map((option) => (
          <SheetOption
            key={option.value}
            label={option.label}
            selected={data.appearance.textSize === option.value}
            onSelect={() => pickTextSize(option.value)}
          />
        ))}
      </BottomSheet>
    </div>
  );
}
