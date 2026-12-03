/**
 * Precision-dictation preferences: types, defaults, validation, and a
 * small subscribable localStorage-backed store. Client-only by design —
 * dictation never leaves the browser except as the text it produces.
 */

import { normalizeDictionaryTerms } from './dictation-text';

export const DICTATION_SETTINGS_STORAGE_KEY = 'kavora.dictation.settings.v1';

export interface DictationPreferences {
  /** BCP-47 tag; '' means follow the browser/navigator language. */
  language: string;
  /** Spoken commands ("new line", "full stop", "delete that", ...). */
  commands: boolean;
  /** Remove hesitation fillers (um, uh, er, hmm, mm). Minimal by design. */
  removeFillers: boolean;
  /** Add a period when a committed segment ends mid-sentence. */
  autoPunctuation: boolean;
  /** Flag committed segments whose recognizer confidence is low. */
  confidenceAlerts: boolean;
  /** Custom vocabulary corrected for near-miss spellings. */
  dictionary: string[];
}

export const DEFAULT_DICTATION_PREFERENCES: DictationPreferences = {
  language: '',
  commands: true,
  removeFillers: true,
  autoPunctuation: false,
  confidenceAlerts: true,
  dictionary: [],
};

/** Recognizer confidence below this marks a committed segment for review. */
export const LOW_CONFIDENCE_THRESHOLD = 0.55;

/** Languages offered in the dictation settings UI ('' = auto). */
export const DICTATION_LANGUAGE_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: 'Auto (browser language)' },
  { value: 'en-US', label: 'English (US)' },
  { value: 'en-GB', label: 'English (UK)' },
  { value: 'en-IN', label: 'English (India)' },
  { value: 'en-AU', label: 'English (Australia)' },
  { value: 'hi-IN', label: 'हिन्दी (भारत)' },
  { value: 'es-ES', label: 'Español' },
  { value: 'es-MX', label: 'Español (México)' },
  { value: 'fr-FR', label: 'Français' },
  { value: 'de-DE', label: 'Deutsch' },
  { value: 'pt-BR', label: 'Português (Brasil)' },
  { value: 'ja-JP', label: '日本語' },
  { value: 'ko-KR', label: '한국어' },
  { value: 'zh-CN', label: '中文 (简体)' },
  { value: 'ru-RU', label: 'Русский' },
];

/** Coerce arbitrary stored input into valid preferences, field by field. */
export function sanitizeDictationPreferences(input: unknown): DictationPreferences {
  const defaults = DEFAULT_DICTATION_PREFERENCES;
  if (!input || typeof input !== 'object') return { ...defaults };
  const raw = input as Record<string, unknown>;
  const language =
    typeof raw.language === 'string' &&
    DICTATION_LANGUAGE_OPTIONS.some((option) => option.value === raw.language)
      ? raw.language
      : defaults.language;
  const bool = (value: unknown, fallback: boolean): boolean =>
    typeof value === 'boolean' ? value : fallback;
  return {
    language,
    commands: bool(raw.commands, defaults.commands),
    removeFillers: bool(raw.removeFillers, defaults.removeFillers),
    autoPunctuation: bool(raw.autoPunctuation, defaults.autoPunctuation),
    confidenceAlerts: bool(raw.confidenceAlerts, defaults.confidenceAlerts),
    dictionary: Array.isArray(raw.dictionary)
      ? normalizeDictionaryTerms(raw.dictionary.filter((t): t is string => typeof t === 'string'))
      : defaults.dictionary,
  };
}

export function readDictationPreferences(): DictationPreferences {
  if (typeof window === 'undefined') return { ...DEFAULT_DICTATION_PREFERENCES };
  try {
    const raw = window.localStorage.getItem(DICTATION_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_DICTATION_PREFERENCES };
    return sanitizeDictationPreferences(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DICTATION_PREFERENCES };
  }
}

export function writeDictationPreferences(preferences: DictationPreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      DICTATION_SETTINGS_STORAGE_KEY,
      JSON.stringify(sanitizeDictationPreferences(preferences)),
    );
  } catch {
    // Private-mode or quota failures must not break dictation.
  }
}

/* ------------------------------------------------------------------------- */
/* Subscribable store (useSyncExternalStore-compatible)                       */
/* ------------------------------------------------------------------------- */

type Listener = () => void;

let snapshot: DictationPreferences = readDictationPreferences();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener();
}

export const dictationSettingsStore = {
  get(): DictationPreferences {
    return snapshot;
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  update(patch: Partial<DictationPreferences>): void {
    snapshot = sanitizeDictationPreferences({ ...snapshot, ...patch });
    writeDictationPreferences(snapshot);
    emit();
  },
  /** Test seam: reset to defaults without touching localStorage listeners. */
  resetForTests(next?: DictationPreferences): void {
    snapshot = next ? sanitizeDictationPreferences(next) : { ...DEFAULT_DICTATION_PREFERENCES };
    emit();
  },
};

/**
 * Resolve the recognition language: the user's explicit choice wins, then
 * the best navigator language the browser is likely to support, then en-US.
 */
export function resolveDictationLanguage(
  preferences: DictationPreferences,
  navigatorLanguages: readonly string[] = [],
): string {
  if (preferences.language) return preferences.language;
  for (const candidate of navigatorLanguages) {
    if (!candidate) continue;
    const base = candidate.split('-')[0];
    const supported = DICTATION_LANGUAGE_OPTIONS.some(
      (option) => option.value && option.value.split('-')[0] === base,
    );
    if (supported) return candidate;
  }
  return 'en-US';
}
