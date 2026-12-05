/**
 * Depth detection for Kavora responses.
 *
 * Simple conversational turns remain concise. Explicit long-form requests,
 * substantial analytical questions, multi-part prompts, Think mode, and the
 * Detailed preference receive the deep-answer contract.
 */

export type AnswerDepth = 'everyday' | 'deep';

export interface AnswerDepthFlags {
  extendedThinking?: boolean;
  responseStyle?: 'concise' | 'balanced' | 'detailed';
}

const DEEP_REQUEST_PATTERN =
  /\b(?:in[-\s]?depth|detailed|detail(?:ed)?ly|comprehensive(?:ly)?|exhaustive(?:ly)?|thorough(?:ly)?|deep[-\s]?dive|in[-\s]?detail|essay|report|white[-\s]?paper|handbook|playbook|roadmap|compare\s+and\s+contrast|full\s+(?:analysis|breakdown|explanation|overview|picture|guide)|complete\s+(?:guide|overview|picture|analysis)|write\s+(?:a|an|the|me|us)?\s*(?:(?:long|detailed|full|complete|thorough|professional|in[-\s]?depth)\s+){1,2}[\w-]+|explain\s+(?:everything|fully|in\s+detail|thoroughly)|everything\s+(?:about|I\s+need\s+to\s+know)|all\s+the\s+details|long[-\s]?form|report[-\s]?grade)\b/i;

/** Complex intent that benefits from analysis even when the user did not say "detailed". */
const ANALYTICAL_REQUEST_PATTERN =
  /\b(?:analyse|analyze|evaluate|assess|investigate|diagnose|compare|trade[-\s]?offs?|pros\s+and\s+cons|root\s+cause|why\s+does|how\s+does|how\s+would|architecture|strategy|migration|security|performance|reliability|research)\b/i;

/** Code generation should be precise, but report formatting usually hurts it. */
const CODE_REQUEST_PATTERN =
  /\b(?:write|create|implement|fix|debug|refactor)\b[\s\S]{0,50}\b(?:code|function|class|component|endpoint|query|script|bug)\b/i;

const MULTI_QUESTION_MIN_CHARS = 120;
const MULTI_QUESTION_MIN_MARKS = 2;
const ANALYTICAL_MIN_CHARS = 80;
const MIN_DEEP_CHARS = 3;

export function detectAnswerDepth(
  latestUserMessage: string,
  flags: AnswerDepthFlags = {},
): AnswerDepth {
  if (flags.extendedThinking === true) return 'deep';

  const text = latestUserMessage.trim();
  if (text.length < MIN_DEEP_CHARS) return 'everyday';

  // A per-turn explicit request always overrides a standing concise preference.
  if (DEEP_REQUEST_PATTERN.test(text)) return 'deep';
  if (flags.responseStyle === 'detailed') return 'deep';
  if (flags.responseStyle === 'concise') return 'everyday';

  const questionMarks = (text.match(/\?/g) ?? []).length;
  if (questionMarks >= MULTI_QUESTION_MIN_MARKS && text.length >= MULTI_QUESTION_MIN_CHARS) {
    return 'deep';
  }

  // Avoid turning ordinary code generation into an essay. Complex code still
  // gets correctness requirements from the base system prompt and Think mode.
  if (CODE_REQUEST_PATTERN.test(text)) return 'everyday';

  if (text.length >= ANALYTICAL_MIN_CHARS && ANALYTICAL_REQUEST_PATTERN.test(text)) {
    return 'deep';
  }

  return 'everyday';
}

export function latestUserContent(
  messages: ReadonlyArray<{ role: string; content: string }>,
): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user') return message.content;
  }
  return '';
}
