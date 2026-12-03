'use client';

/**
 * Dictation settings card: language, spoken commands, filler removal,
 * smart punctuation, confidence alerts, and the custom vocabulary.
 *
 * Lives in the Voice settings section next to the microphone test. All
 * preferences stay on this device (localStorage) — dictation audio never
 * leaves the browser except as the text it produces.
 */

import { useCallback, useState, useSyncExternalStore } from 'react';
import { Languages, ListChecks, Mic, Sparkles, Trash2, Wand2 } from 'lucide-react';
import { SettingsCard } from '@/features/settings/SettingsCard';
import { SettingsRow } from '@/features/settings/SettingsRow';
import { BottomSheet, SheetOption } from '@/features/settings/BottomSheet';
import {
  DICTATION_LANGUAGE_OPTIONS,
  dictationSettingsStore,
  resolveDictationLanguage,
} from './dictation-settings';
import { normalizeDictionaryTerms } from './dictation-text';

export function DictationSettingsCard() {
  const preferences = useSyncExternalStore(
    dictationSettingsStore.subscribe,
    dictationSettingsStore.get,
    () => dictationSettingsStore.get(),
  );
  const [sheetOpen, setSheetOpen] = useState(false);
  const [termInput, setTermInput] = useState('');

  const languageLabel = (() => {
    if (typeof navigator === 'undefined') return DICTATION_LANGUAGE_OPTIONS[0].label;
    const languages =
      Array.isArray(navigator.languages) && navigator.languages.length > 0
        ? navigator.languages
        : navigator.language
          ? [navigator.language]
          : [];
    const resolved = resolveDictationLanguage(preferences, languages);
    return (
      DICTATION_LANGUAGE_OPTIONS.find((option) => option.value === resolved)?.label ?? resolved
    );
  })();

  const addTerms = useCallback(() => {
    const candidates = termInput
      .split(/[,\n]/)
      .map((term) => term.trim())
      .filter(Boolean);
    if (candidates.length === 0) return;
    const merged = normalizeDictionaryTerms([...preferences.dictionary, ...candidates]);
    dictationSettingsStore.update({ dictionary: merged });
    setTermInput('');
  }, [preferences.dictionary, termInput]);

  const removeTerm = useCallback(
    (term: string) => {
      dictationSettingsStore.update({
        dictionary: preferences.dictionary.filter((entry) => entry !== term),
      });
    },
    [preferences.dictionary],
  );

  return (
    <>
      <SettingsCard label="Voice dictation">
        <SettingsRow
          label="Recognition language"
          value={languageLabel}
          icon={Languages}
          onClick={() => setSheetOpen(true)}
        />
        <SettingsRow
          label="Spoken commands"
          value="“new line”, “full stop”, “delete that”"
          icon={ListChecks}
          toggle={{
            checked: preferences.commands,
            onChange: (checked) => dictationSettingsStore.update({ commands: checked }),
          }}
        />
        <SettingsRow
          label="Remove filler words"
          value="um, uh, hmm — nothing else"
          icon={Wand2}
          toggle={{
            checked: preferences.removeFillers,
            onChange: (checked) => dictationSettingsStore.update({ removeFillers: checked }),
          }}
        />
        <SettingsRow
          label="Smart punctuation"
          value="End paused sentences with a period"
          icon={Sparkles}
          toggle={{
            checked: preferences.autoPunctuation,
            onChange: (checked) => dictationSettingsStore.update({ autoPunctuation: checked }),
          }}
        />
        <SettingsRow
          label="Confidence alerts"
          value="Flag segments the recognizer is unsure about"
          icon={Mic}
          toggle={{
            checked: preferences.confidenceAlerts,
            onChange: (checked) => dictationSettingsStore.update({ confidenceAlerts: checked }),
          }}
        />
        <div className="px-4 py-3 border-t border-[var(--kv-settings-border)]">
          <div className="flex items-center justify-between text-sm text-[var(--kv-settings-muted)] mb-2">
            <span>Custom vocabulary</span>
            <span className="tabular-nums">{preferences.dictionary.length}/50</span>
          </div>
          <p className="m-0 mb-2 text-xs text-[var(--kv-settings-muted)]">
            Add product names, people, or jargon. Near-miss spellings of these terms are corrected
            as you dictate.
          </p>
          <div className="flex items-center gap-2">
            <input
              type="text"
              className="kv-settings-input min-w-0 flex-1"
              placeholder="Add a term, e.g. Kavora"
              aria-label="Add a dictionary term"
              value={termInput}
              maxLength={40}
              onChange={(event) => setTermInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  addTerms();
                }
              }}
            />
            <button
              type="button"
              className="kv-settings-submit shrink-0"
              onClick={addTerms}
              disabled={termInput.trim().length === 0}
            >
              Add
            </button>
          </div>
          {preferences.dictionary.length > 0 && (
            <ul className="mt-2 flex flex-wrap gap-1.5" aria-label="Dictionary terms">
              {preferences.dictionary.map((term) => (
                <li
                  key={term}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--kv-settings-border)] px-2.5 py-1 text-xs"
                >
                  <span>{term}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${term}`}
                    className="inline-flex text-[var(--kv-settings-muted)] hover:text-[var(--danger)]"
                    onClick={() => removeTerm(term)}
                  >
                    <Trash2 className="h-3 w-3" strokeWidth={1.75} aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </SettingsCard>

      <BottomSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title="Recognition language"
        listRole="radiogroup"
      >
        {DICTATION_LANGUAGE_OPTIONS.map((option) => (
          <SheetOption
            key={option.value || 'auto'}
            label={option.label}
            selected={preferences.language === option.value}
            onSelect={() => {
              dictationSettingsStore.update({ language: option.value });
              setSheetOpen(false);
            }}
          />
        ))}
      </BottomSheet>
    </>
  );
}
