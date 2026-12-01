'use client';

import { useCallback } from 'react';
import { useTheme } from 'next-themes';
import { THEME_VALUES, type ThemePreference } from './settings-schema';
import { useSettings, type UseSettingsResult } from './use-settings';

/**
 * Normalize an untrusted theme value (quick menu, palette, sheet, stored
 * cache) to a valid ThemePreference. Returns null for anything else so
 * callers can no-op instead of persisting garbage.
 */
export function normalizeThemePreference(value: unknown): ThemePreference | null {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return (THEME_VALUES as readonly string[]).includes(normalized)
    ? (normalized as ThemePreference)
    : null;
}

export interface UseThemePreferenceResult extends UseSettingsResult {
  /** The persisted Kavora theme preference ('light' | 'dark' | 'system'). */
  theme: ThemePreference;
  /**
   * The one shared theme-change path. Every theme control (sidebar quick
   * menu, command palette, Appearance Settings) goes through here:
   *
   * 1. Applies the theme immediately via next-themes (visible change now,
   *    and next-themes persists its own key for the pre-paint script).
   * 2. Runs the settings store update: local state, localStorage cache,
   *    and a debounced PATCH /api/settings for signed-in users.
   *
   * Appearance application to the document is applied by the apply-effect
   * inside useSettings, so both steps always agree.
   */
  setThemePreference: (value: string) => void;
}

export function useThemePreference(): UseThemePreferenceResult {
  const { setTheme } = useTheme();
  const settings = useSettings();
  const { update } = settings;

  const setThemePreference = useCallback(
    (value: string) => {
      const next = normalizeThemePreference(value);
      if (!next) return;
      // Immediate visible change, then persist through the settings store.
      // The store's apply-effect re-applies the same value; it is idempotent.
      setTheme(next);
      update({ appearance: { theme: next } });
    },
    [setTheme, update],
  );

  return {
    ...settings,
    theme: settings.data.appearance.theme,
    setThemePreference,
  };
}
