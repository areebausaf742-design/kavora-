/**
 * Pure text transformations for Kavora's precision dictation.
 *
 * Faithful-transcript policy (the single most important accuracy rule,
 * backed by the voice-input research in docs/VOICE-DICTATION.md): never
 * rewrite, reorder, or paraphrase what the speaker said. The pipeline only:
 *
 *   1. Converts spoken dictation commands ("new line", "पूर्ण विराम",
 *      "delete that", ...) into punctuation, newlines, or deletions.
 *   2. Minimally strips hesitation fillers (um, uh, er, hmm, mm) — nothing
 *      else is ever removed.
 *   3. Corrects near-miss spellings of the user's custom dictionary terms
 *      (proper nouns, product names, jargon) by bounded edit distance.
 *   4. Applies sentence capitalization the recognizer missed.
 *
 * Every function here is pure and unit-tested in tests/voice-dictation-text.test.ts.
 */

/* ------------------------------------------------------------------------- */
/* Dictation commands                                                        */
/* ------------------------------------------------------------------------- */

export type DictationCommandId =
  | 'new-line'
  | 'new-paragraph'
  | 'period'
  | 'comma'
  | 'question-mark'
  | 'exclamation'
  | 'colon'
  | 'semicolon'
  | 'dash'
  | 'delete-that'
  | 'delete-last-word';

interface CommandRule {
  id: DictationCommandId;
  /** Phrases, longest first within a rule; matched case-insensitively. */
  phrases: string[];
  /** Symbol inserted for punctuation commands; '' for deletion commands. */
  symbol: string;
}

/**
 * Command phrases in English plus Hindi (Devanagari), including Hinglish
 * spellings of punctuation terms. Longer phrases are ordered first so
 * "new paragraph" never degrades into "new" + "paragraph".
 */
const COMMAND_RULES: readonly CommandRule[] = [
  {
    id: 'delete-last-word',
    phrases: ['delete last word', 'delete the last word', 'अंतिम शब्द हटाएं', 'अंतिम शब्द हटाओ'],
    symbol: '',
  },
  {
    id: 'delete-that',
    phrases: [
      'delete that',
      'scrap that',
      'strike that',
      'cancel that',
      'forget that',
      'यह हटाएं',
      'यह हटा दो',
    ],
    symbol: '',
  },
  {
    id: 'new-paragraph',
    phrases: ['new paragraph', 'start a new paragraph', 'नया पैराग्राफ', 'नया अनुच्छेद'],
    symbol: '\n\n',
  },
  {
    id: 'new-line',
    phrases: ['new line', 'next line', 'नई लाइन', 'नई पंक्ति', 'नयी लाइन'],
    symbol: '\n',
  },
  { id: 'question-mark', phrases: ['question mark', 'प्रश्न चिह्न', 'प्रश्नचिह्न'], symbol: '?' },
  {
    id: 'exclamation',
    phrases: ['exclamation mark', 'exclamation point', 'विस्मयादिबोधक चिह्न', 'विस्मयादिबोधक'],
    symbol: '!',
  },
  { id: 'period', phrases: ['full stop', 'period', 'पूर्ण विराम', 'पूर्णविराम'], symbol: '.' },
  { id: 'comma', phrases: ['comma', 'अल्प विराम', 'अल्पविराम', 'कॉमा'], symbol: ',' },
  { id: 'colon', phrases: ['colon', 'दो बिंदु', 'कोलन'], symbol: ':' },
  { id: 'semicolon', phrases: ['semicolon', 'अर्ध विराम', 'सेमीकोलन'], symbol: ';' },
  // "em dash" only: bare "dash" is a common everyday word and would
  // false-trigger inside normal sentences.
  { id: 'dash', phrases: ['em dash', 'डैश'], symbol: '-' },
];

export interface DictationCommandHit {
  id: DictationCommandId;
  /** Symbol that replaced the phrase ('' for deletions). */
  symbol: string;
}

export interface CommandApplicationResult {
  /** Segment with commands converted; punctuation spacing normalized. */
  text: string;
  /** Commands fired, in order of appearance. */
  fired: DictationCommandHit[];
}

/**
 * Marker embedded in the text stream where a deletion command was spoken.
 * The marker must contain no punctuation and no spaces: the punctuation
 * spacing normalizer runs over the same text and would otherwise rewrite
 * the marker itself (a bug this format makes structurally impossible).
 */
const DELETE_MARKER_PREFIX = '\u0000DELETE';
const DELETE_MARKER_SUFFIX = '\u0000';

const deleteMarker = (id: DictationCommandId): string =>
  `${DELETE_MARKER_PREFIX}${id}${DELETE_MARKER_SUFFIX}`;

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** \b only works for ASCII; Devanagari phrases match on phrase boundaries. */
const isAsciiPhrase = (phrase: string): boolean => /^[\x20-\x7E]+$/.test(phrase);

const phrasePattern = (phrase: string): RegExp => {
  const inner = escapeRegExp(phrase).replace(/\s+/g, '\\s+');
  // \b word boundaries only work for ASCII; Devanagari phrases are long and
  // distinctive enough to match on phrase boundaries alone.
  return isAsciiPhrase(phrase) ? new RegExp(`\\b(?:${inner})\\b`, 'gi') : new RegExp(inner, 'gi');
};

/**
 * Convert dictation commands in one raw segment. Punctuation phrases become
 * their symbol with spacing normalized; deletion commands are reported so
 * the caller can act on the composed draft.
 */
export function applyDictationCommands(
  segment: string,
  options: { commandsEnabled: boolean } = { commandsEnabled: true },
): CommandApplicationResult {
  if (!options.commandsEnabled || !segment) return { text: segment, fired: [] };
  let text = segment;
  const fired: DictationCommandHit[] = [];
  for (const rule of COMMAND_RULES) {
    for (const phrase of rule.phrases) {
      const pattern = phrasePattern(phrase);
      if (!pattern.test(text)) continue;
      text = text.replace(pattern, rule.symbol ? ` ${rule.symbol} ` : ` ${deleteMarker(rule.id)} `);
      fired.push({ id: rule.id, symbol: rule.symbol });
    }
  }
  if (fired.length === 0) return { text, fired: [] };
  text = normalizePunctuationSpacing(text);
  return { text, fired };
}

/**
 * Normalize spacing around inserted symbols: no space before closing
 * punctuation, single space after it, no space around newlines. Decimals
 * (3.14) and digits after punctuation are never touched.
 */
function normalizePunctuationSpacing(text: string): string {
  let out = text.replace(/[ \t]+([.,;:!?])/g, '$1');
  out = out.replace(/([.,;:!?])(?=[A-Za-z\u0900-\u097F])/g, '$1 ');
  out = out.replace(/[ \t]*\n[ \t]*/g, '\n');
  out = out.replace(/\n{3,}/g, '\n\n');
  out = out.replace(/[ \t]{2,}/g, ' ');
  return out.trim();
}

/**
 * Split a command-processed segment into ordered steps: text chunks to
 * append and deletion commands to execute between them. Deletions act on
 * the composed draft in spoken order, so "hello delete last word new
 * line world" appends "Hello", removes "word"... in the right sequence.
 */
export type DictationStep =
  | { type: 'append'; text: string }
  | { type: 'delete'; id: Extract<DictationCommandId, 'delete-that' | 'delete-last-word'> };

const DELETE_MARKER_PATTERN = /\u0000DELETE(delete-that|delete-last-word)\u0000/g;

export function splitOnDeleteCommands(text: string): DictationStep[] {
  const steps: DictationStep[] = [];
  let lastIndex = 0;
  for (const match of text.matchAll(DELETE_MARKER_PATTERN)) {
    const chunk = text.slice(lastIndex, match.index);
    if (chunk.trim()) steps.push({ type: 'append', text: chunk.trim() });
    steps.push({
      type: 'delete',
      id: match[1] === 'delete-last-word' ? 'delete-last-word' : 'delete-that',
    });
    lastIndex = (match.index ?? 0) + match[0].length;
  }
  const tail = text.slice(lastIndex);
  if (tail.trim()) steps.push({ type: 'append', text: tail.trim() });
  return steps;
}

/* ------------------------------------------------------------------------- */
/* Filler removal (minimal, by design)                                       */
/* ------------------------------------------------------------------------- */

/**
 * Hesitation fillers only. "like", "you know", "actually", and every real
 * word stay: research shows aggressive cleanup destroys the relationships
 * between facts that the model needs. Word boundaries protect real words
 * ("umbrella" is untouched).
 */
const FILLER_PATTERN = /\b(?:um+|uh+|er+|hmm+|mm+|mhm+)\b/gi;

export function stripFillers(text: string): string {
  if (!text) return text;
  let out = text.replace(FILLER_PATTERN, '');
  // Clean the artifacts removal leaves behind: dangling spaces before
  // punctuation, collapsed duplicate commas ("So, um, we" -> "So, we"),
  // leading debris, and double spaces.
  out = out.replace(/[ \t]+([.,;:!?])/g, '$1');
  out = out.replace(/,(\s*),/g, ',');
  out = out.replace(/,([A-Za-z\u0900-\u097F])/g, ', $1');
  out = out.replace(/^[\s,;:]+/, '');
  out = out.replace(/[ \t]{2,}/g, ' ');
  return out;
}

/* ------------------------------------------------------------------------- */
/* Custom dictionary with bounded fuzzy correction                           */
/* ------------------------------------------------------------------------- */

const MAX_DICTIONARY_TERMS = 50;
const MAX_TERM_LENGTH = 40;

/** Normalize user-entered dictionary terms: trim, dedupe (case-insensitive), cap. */
export function normalizeDictionaryTerms(terms: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const term of terms) {
    const trimmed = term.trim().replace(/\s+/g, ' ');
    if (trimmed.length < 2 || trimmed.length > MAX_TERM_LENGTH) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_DICTIONARY_TERMS) break;
  }
  return out;
}

/** Bounded Levenshtein distance; returns threshold + 1 when it exceeds max. */
export function editDistance(a: string, b: string, max: number): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > max) return max + 1;
    prev = curr;
  }
  return prev[b.length];
}

/** Word-like spans (letters, digits, apostrophes, hyphens). */
const WORD_SPAN = /[\p{L}\p{N}'-]+/gu;

/** Characters that mark a span as part of a path, URL, email, or code. */
const CODE_CONTEXT = /[/:@_\\<>|={}]/;

function fuzzyThreshold(term: string): number {
  const letters = term.replace(/[^\p{L}\p{N}]/gu, '').length;
  if (letters >= 9) return 2;
  if (letters >= 5) return 1;
  return 0; // Short terms are exact-match only; too risky to fuzzy-correct.
}

/**
 * Apply the user's custom dictionary: exact phrases take canonical spelling,
 * and single-word terms near-miss-correct bounded fuzzy variants ("kavora"
 * misheard as "kavory" -> "Kavora"). Spans inside paths, URLs, emails, and
 * code-like contexts are never touched. Everything else is untouched.
 */
export function applyCustomDictionary(text: string, rawTerms: readonly string[]): string {
  const terms = normalizeDictionaryTerms(rawTerms);
  if (terms.length === 0 || !text) return text;
  const exactTerms = terms.filter((term) => term.includes(' '));
  const wordTerms = terms.filter((term) => !term.includes(' '));
  let out = text;

  // Exact multi-word phrases: canonical casing, whole-phrase boundaries.
  for (const term of exactTerms) {
    const pattern = new RegExp(`\\b${escapeRegExp(term).replace(/\s+/g, '\\s+')}\\b`, 'gi');
    out = out.replace(pattern, term);
  }
  if (wordTerms.length === 0) return out;

  // Word terms: rebuild the string span by span so each span can inspect its
  // surrounding characters (a span between slashes is a path, not a word).
  const parts: string[] = [];
  let lastIndex = 0;
  for (const match of out.matchAll(WORD_SPAN)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    const prevChar = start > 0 ? out[start - 1] : '';
    const nextChar = end < out.length ? out[end] : '';
    parts.push(out.slice(lastIndex, start));
    lastIndex = end;
    if (CODE_CONTEXT.test(prevChar) || CODE_CONTEXT.test(nextChar)) {
      parts.push(match[0]);
      continue;
    }
    const span = match[0];
    const lower = span.toLowerCase();
    let corrected: string | null = null;
    for (const term of wordTerms) {
      const termLower = term.toLowerCase();
      if (lower === termLower) {
        corrected = term; // Canonical casing.
        break;
      }
      const threshold = fuzzyThreshold(term);
      if (threshold === 0 || span.length < 4) continue;
      if (editDistance(lower, termLower, threshold) <= threshold) {
        corrected = term;
        break;
      }
    }
    parts.push(corrected && corrected !== span ? corrected : span);
  }
  parts.push(out.slice(lastIndex));
  return parts.join('');
}

/* ------------------------------------------------------------------------- */
/* Capitalization and terminal punctuation                                   */
/* ------------------------------------------------------------------------- */

/**
 * Capitalize the first letter of the segment and of every sentence after
 * terminal punctuation. Nothing else changes: no lowercasing, no touching
 * interior words (faithful policy — the recognizer's proper-noun casing is
 * kept even when unusual). Decimals are never treated as sentence ends:
 * only a terminal mark followed by whitespace (or end of string) counts.
 */
export function smartCapitalize(text: string): string {
  if (!text) return text;
  const chars = Array.from(text);
  const isLetter = (ch: string) => /\p{L}/u.test(ch);
  const upper = (ch: string) => ch.toUpperCase();

  // Segment start.
  for (let i = 0; i < chars.length; i += 1) {
    if (isLetter(chars[i])) {
      chars[i] = upper(chars[i]);
      break;
    }
  }
  // After terminal punctuation + whitespace.
  let afterEnd = false;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    if (afterEnd) {
      if (/\s/.test(ch)) continue;
      if (isLetter(ch)) {
        chars[i] = upper(ch);
        afterEnd = false;
      } else {
        afterEnd = false;
      }
      continue;
    }
    if (ch === '.' || ch === '!' || ch === '?') {
      const next = chars[i + 1];
      if (next === undefined || /\s/.test(next)) {
        afterEnd = true;
      }
    }
  }
  return chars.join('');
}

/**
 * Smart punctuation assist (opt-in): when a committed segment ends mid-sentence
 * because the speaker paused, terminate it with a period. Trailing newlines
 * (from spoken "new line" commands) keep the period before them. Never adds
 * punctuation inside a segment; never touches text ending in symbols.
 */
export function ensureTerminalPunctuation(text: string): string {
  if (!text) return text;
  const body = text.trimEnd();
  if (!body) return text;
  const trailing = text.slice(body.length);
  const lastChar = body[body.length - 1];
  if (/[.?!;,:"'`)\]}-]/.test(lastChar)) return text;
  return `${body}.${trailing}`;
}

/* ------------------------------------------------------------------------- */
/* Full commit pipeline                                                      */
/* ------------------------------------------------------------------------- */

export interface DictationPipelineInput {
  /** Raw final transcript chunk from the recognizer. */
  segment: string;
  preferences: {
    commands: boolean;
    removeFillers: boolean;
    autoPunctuation: boolean;
    dictionary: string[];
  };
}

export interface DictationPipelineResult {
  /** Ordered steps: append chunks to the draft, execute deletions between them. */
  steps: DictationStep[];
  /** Commands fired, in rule order (informational). */
  fired: DictationCommandHit[];
}

/** Shape one text chunk: fillers, dictionary, capitalization, punctuation. */
function shapeChunk(chunk: string, preferences: DictationPipelineInput['preferences']): string {
  let text = chunk;
  if (preferences.removeFillers) text = stripFillers(text);
  text = applyCustomDictionary(text, preferences.dictionary);
  text = smartCapitalize(text);
  if (preferences.autoPunctuation) text = ensureTerminalPunctuation(text);
  return text.trim();
}

/**
 * The commit pipeline: commands -> ordered steps (append chunks with
 * deletions executed between them in spoken order). Order matters and is
 * pinned by tests/voice-dictation-text.test.ts.
 */
export function processDictatedSegment(input: DictationPipelineInput): DictationPipelineResult {
  const { segment, preferences } = input;
  const commandResult = applyDictationCommands(segment, { commandsEnabled: preferences.commands });
  const rawSteps = splitOnDeleteCommands(commandResult.text);
  const steps: DictationStep[] = rawSteps.map((step) =>
    step.type === 'append' ? { type: 'append', text: shapeChunk(step.text, preferences) } : step,
  );
  return { steps, fired: commandResult.fired };
}
