/**
 * Linear-time primitives for reducing markup to text.
 *
 * The equivalent regexes (`/<[^>]+>/g`, `/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi`,
 * `/<!--[\s\S]*?-->/g`) backtrack to the end of the input for every `<` that has
 * no closing `>` and for every opener without a closing tag. A body made of
 * `<nav ` or `<!--` therefore costs time quadratic in its size: a 200 KB page
 * blocked the event loop for roughly nine seconds, and a page at the 1 MB fetch
 * cap for minutes. Every helper here scans left to right with `indexOf`, so the
 * work is bounded by the input length no matter how hostile the markup is.
 *
 * Results are identical to the regex forms for well-formed markup. The only
 * deliberate difference: an opening tag whose `>` is more than `MAX_TAG_SCAN`
 * characters away is treated as text, because no real element header is that
 * long and scanning it once per nested `<` would reintroduce the quadratic cost.
 */

/** Upper bound on the distance from `<` to its `>` for a tag to be considered. */
export const MAX_TAG_SCAN = 2048;

const WS = /\s/;
const WORD_CHAR = /[A-Za-z0-9_]/;
const LETTER = /[A-Za-z]/;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Linear replacement for `input.replace(/<[^>]+>/g, replacement)`. */
export function replaceTags(input: string, replacement: string): string {
  let output = '';
  let copied = 0;
  let start = input.indexOf('<');
  while (start !== -1) {
    const end = input.indexOf('>', start + 1);
    // No `>` after this `<` means no later `<` can close either.
    if (end === -1) break;
    // `<>` is not a tag: the regex form needs at least one character between.
    if (end === start + 1) {
      start = input.indexOf('<', start + 1);
      continue;
    }
    output += input.slice(copied, start) + replacement;
    copied = end + 1;
    start = input.indexOf('<', copied);
  }
  return output + input.slice(copied);
}

/** Linear replacement for `input.replace(/<!--[\s\S]*?-->/g, replacement)`. */
export function replaceHtmlComments(input: string, replacement = ' '): string {
  let output = '';
  let copied = 0;
  let start = input.indexOf('<!--');
  while (start !== -1) {
    const end = input.indexOf('-->', start + 4);
    if (end === -1) break;
    output += input.slice(copied, start) + replacement;
    copied = end + 3;
    start = input.indexOf('<!--', copied);
  }
  return output + input.slice(copied);
}

export interface ClosingTag {
  /** Index of the `<` in `</name>`. */
  start: number;
  /** Index just past the `>`. */
  end: number;
  /** Lower-cased tag name. */
  name: string;
}

/**
 * Find the first closing tag at or after `from`.
 *
 * - `name` given: matches `</name\s*>` case-insensitively (the regex `\1` backreference
 *   is case-insensitive under the `i` flag, so this mirrors it).
 * - `name` null: any `</letters\s*>` (the `/<\/[a-z]+\s*>/i` form).
 *
 * Whitespace after the name is skipped with a pointer rather than `\s*`, so a
 * run of spaces is never rescanned for every candidate before it.
 */
export function findClosingTag(
  input: string,
  from: number,
  name: string | null,
): ClosingTag | undefined {
  const candidate = name === null ? /<\/[a-z]/gi : new RegExp(`</${escapeRegExp(name)}`, 'gi');
  candidate.lastIndex = from;
  for (let match = candidate.exec(input); match; match = candidate.exec(input)) {
    const start = match.index;
    let cursor = start + match[0].length;
    // `/<\/[a-z]+\s*>/` consumes the whole tag name before requiring `>`.
    if (name === null) while (LETTER.test(input[cursor] ?? '')) cursor += 1;
    while (WS.test(input[cursor] ?? '')) cursor += 1;
    if (input[cursor] === '>') {
      const nameStart = start + 2;
      const nameEnd = name === null ? cursor : nameStart + name.length;
      return { start, end: cursor + 1, name: input.slice(nameStart, nameEnd).toLowerCase() };
    }
    // Nothing inside a whitespace run can start a closing tag, so the search
    // may resume at the first non-whitespace character.
    candidate.lastIndex = Math.max(cursor, start + 1);
  }
  return undefined;
}

interface OpenTagMatch {
  /** Index of the `<`. */
  start: number;
  /** Index just past the matched name. */
  nameEnd: number;
  /** Lower-cased tag name. */
  name: string;
}

/**
 * Visit opening tags in document order: `<name\b` for one of `names`, or any
 * `<letters` when `names` is null. `visit` returns the index to continue from.
 */
function forEachOpenTag(
  input: string,
  names: readonly string[] | null,
  visit: (match: OpenTagMatch) => number | 'stop',
): void {
  const opener =
    names === null ? /<([a-z]+)/gi : new RegExp(`<(${names.map(escapeRegExp).join('|')})\\b`, 'gi');
  opener.lastIndex = 0;
  for (let match = opener.exec(input); match; match = opener.exec(input)) {
    const next = visit({
      start: match.index,
      nameEnd: match.index + match[0].length,
      name: match[1].toLowerCase(),
    });
    if (next === 'stop') return;
    opener.lastIndex = next;
  }
}

/**
 * Linear replacement for
 * `input.replace(/<(a|b)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, replacement)`.
 *
 * A named element whose closing tag is missing from the rest of the input can
 * never be matched, and neither can any later opener of the same name, so each
 * name scans for its closer at most once in vain.
 */
export function replacePairedElements(
  input: string,
  names: readonly string[],
  replacement = ' ',
): string {
  const unclosable = new Set<string>();
  let output = '';
  let copied = 0;
  forEachOpenTag(input, names, (match) => {
    const tagEnd = input.indexOf('>', match.nameEnd);
    // The regex form fails for every later opener too when no `>` remains.
    if (tagEnd === -1) return 'stop';
    if (unclosable.has(match.name)) return match.nameEnd;
    const closing = findClosingTag(input, tagEnd + 1, match.name);
    if (!closing) {
      unclosable.add(match.name);
      return match.nameEnd;
    }
    output += input.slice(copied, match.start) + replacement;
    copied = closing.end;
    return closing.end;
  });
  return output + input.slice(copied);
}

/**
 * Linear replacement for `input.replace(/<name\b[^>]*\/>/gi, replacement)`: only
 * self-closing open tags (`/>`), matched against the first `>` after the opener.
 */
export function replaceSelfClosingTags(
  input: string,
  names: readonly string[],
  replacement: string,
): string {
  let output = '';
  let copied = 0;
  forEachOpenTag(input, names, (match) => {
    const tagEnd = input.indexOf('>', match.nameEnd);
    if (tagEnd === -1) return 'stop';
    if (input[tagEnd - 1] !== '/') return match.nameEnd;
    output += input.slice(copied, match.start) + replacement;
    copied = tagEnd + 1;
    return copied;
  });
  return output + input.slice(copied);
}

/**
 * Linear stand-in for `/<opener>[^>]*>([\s\S]*?)<\/closer\s*>/i`: the content
 * of the first element whose open tag passes `accepts`.
 *
 * - `names`: the opening tag names (`<name\b`), or null for any `<letters` tag.
 * - `closer`: `"self"` for the opening tag's own name, a tag name, or null for
 *   any closing tag (`/<\/[a-z]+\s*>/`).
 *
 * An open tag whose `>` is more than `MAX_TAG_SCAN` characters away is skipped:
 * nested `<` inside such a tag would otherwise each rescan it.
 */
export function firstPairedElement(
  input: string,
  names: readonly string[] | null,
  accepts: (tagText: string) => boolean,
  closer: 'self' | string | null,
): string | undefined {
  let found: string | undefined;
  const unclosable = new Set<string>();
  forEachOpenTag(input, names, (match) => {
    const tagEnd = input.indexOf('>', match.nameEnd);
    if (tagEnd === -1) return 'stop';
    if (tagEnd - match.start > MAX_TAG_SCAN) return match.nameEnd;
    if (!accepts(input.slice(match.start, tagEnd + 1))) return match.nameEnd;
    const closingName = closer === 'self' ? match.name : closer;
    if (closingName !== null && unclosable.has(closingName)) return match.nameEnd;
    const closing = findClosingTag(input, tagEnd + 1, closingName);
    if (!closing) {
      if (closingName !== null) unclosable.add(closingName);
      return match.nameEnd;
    }
    found = input.slice(tagEnd + 1, closing.start);
    return 'stop';
  });
  return found;
}
