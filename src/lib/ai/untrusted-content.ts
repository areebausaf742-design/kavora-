/**
 * Helpers for embedding untrusted text (web pages, client-supplied context, and
 * earlier user messages) inside a model prompt without letting it impersonate
 * the prompt's own structure.
 */

/** Collapse whitespace and cut at a word-safe boundary, marking any cut explicitly. */
export function compactText(value: string, maxChars: number): { text: string; truncated: boolean } {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxChars) return { text: normalized, truncated: false };
  const cut = normalized.slice(0, Math.max(1, maxChars - 1));
  const boundary = cut.lastIndexOf(' ');
  const base = boundary > maxChars * 0.6 ? cut.slice(0, boundary) : cut;
  return { text: `${base.trimEnd()}…`, truncated: true };
}

/**
 * Neutralize markup so untrusted text can never open or close a Kavora-owned
 * delimiter tag. Angle brackets become HTML entities, which keeps the text readable.
 */
export function escapeUntrusted(value: string): string {
  return value.replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
