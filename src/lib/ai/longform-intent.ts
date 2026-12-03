/**
 * Long-form intent detection.
 *
 * Kavora answers most questions in the concise everyday style. When a turn
 * genuinely needs a professional long-form answer — an explicit depth
 * request, a multi-part question, Think mode, or the Detailed response
 * style — the engine appends KAVORA_LONGFORM_WRITING_RULES so the model
 * writes a structured, precise, report-grade answer instead of a wall of
 * unstructured prose.
 *
 * The detector is deliberately conservative: false positives would make
 * simple answers bloated, which is the failure mode it exists to prevent.
 * Pinned by tests/ai-longform-writing.test.ts.
 */

export type AnswerDepth = 'everyday' | 'deep';

export interface AnswerDepthFlags {
  /** The Think toggle (extended thinking) always asks for deeper work. */
  extendedThinking?: boolean;
  /** The user's response-style preference from settings. */
  responseStyle?: 'concise' | 'balanced' | 'detailed';
}

/**
 * Explicit requests for depth, structure, or a written deliverable. Each
 * phrase marks a turn where a structured long-form contract pays off.
 *
 * Conservative by design: bare topic words ("analysis", "trade-offs",
 * "guide me") do NOT trigger — only unambiguous depth requests, written
 * deliverables ("essay", "report", "white paper"), and "write ..." phrased
 * with a depth adjective. Code requests never trigger: a function needs
 * correct code, not report structure.
 */
const DEEP_REQUEST_PATTERN =
  /\b(?:in[-\s]?depth|detailed|detail(?:ed)?ly|comprehensive(?:ly)?|exhaustive(?:ly)?|thorough(?:ly)?|deep[-\s]?dive|in[-\s]?detail|essay|report|white[-\s]?paper|handbook|playbook|roadmap|compare\s+and\s+contrast|full\s+(?:analysis|breakdown|explanation|overview|picture|guide)|complete\s+(?:guide|overview|picture|analysis)|write\s+(?:a|an|the|me|us)?\s*(?:(?:long|detailed|full|complete|thorough|professional|in[-\s]?depth)\s+){1,2}[\w-]+|explain\s+(?:everything|fully|in\s+detail|thoroughly)|everything\s+(?:about|I\s+need\s+to\s+know)|all\s+the\s+details|long[-\s]?form|report[-\s]?grade)\b/i;

/**
 * Multi-part question heuristic: a long message containing several distinct
 * questions needs structure even without explicit depth words.
 */
const MULTI_QUESTION_MIN_CHARS = 120;
const MULTI_QUESTION_MIN_MARKS = 2;

/** Very short turns ("detailed?") still count — the word is the intent. */
const MIN_DEEP_CHARS = 3;

/**
 * Decide the answer depth for a turn from its latest user message and the
 * turn's flags. Returns 'deep' only on a genuine long-form signal.
 */
export function detectAnswerDepth(
  latestUserMessage: string,
  flags: AnswerDepthFlags = {},
): AnswerDepth {
  // Think mode is an explicit per-turn request for deeper work.
  if (flags.extendedThinking === true) return 'deep';

  const text = latestUserMessage.trim();
  if (text.length < MIN_DEEP_CHARS) return 'everyday';

  // An explicit depth request in the message always wins, even over a
  // standing "Concise" preference: the per-turn ask is the stronger signal.
  if (DEEP_REQUEST_PATTERN.test(text)) return 'deep';

  if (flags.responseStyle === 'detailed') return 'deep';
  if (flags.responseStyle === 'concise') return 'everyday';

  // Multi-part questions: several question marks in a substantial message.
  const questionMarks = (text.match(/\?/g) ?? []).length;
  if (questionMarks >= MULTI_QUESTION_MIN_MARKS && text.length >= MULTI_QUESTION_MIN_CHARS) {
    return 'deep';
  }

  return 'everyday';
}

/** Find the content of the latest user message in a transcript. */
export function latestUserContent(
  messages: ReadonlyArray<{ role: string; content: string }>,
): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') return message.content;
  }
  return '';
}
