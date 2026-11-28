/**
 * Comparison-specific Markdown rendering.
 *
 * The package has no Markdown dependency by design, so comparison cards render
 * a deliberately small, safe subset of Markdown — but they must never drop the
 * *visual* parts of an answer. Tables and images are parsed into first-class
 * blocks so they can be shown at full width (never clipped to one column of a
 * squished grid) and stay readable on phones.
 *
 * Everything here is pure and allocation-bounded: it runs on the client for up
 * to three answers and never touches `fetch`, storage, or the DOM.
 */

export type InlineToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'strong'; text: string }
  | { type: 'emphasis'; text: string }
  | { type: 'link'; text: string; href: string };

export interface ComparisonTable {
  headers: string[];
  /** Column alignment hints from the delimiter row (`:---`, `:---:`, `---:`). */
  align: Array<'left' | 'center' | 'right'>;
  rows: string[][];
}

export type ComparisonBlock =
  | { type: 'heading'; level: 1 | 2 | 3 | 4; tokens: InlineToken[] }
  | { type: 'paragraph'; tokens: InlineToken[] }
  | { type: 'list'; ordered: boolean; items: InlineToken[][] }
  | { type: 'code'; language: string; code: string }
  | { type: 'quote'; tokens: InlineToken[] }
  | { type: 'table'; table: ComparisonTable }
  | { type: 'image'; alt: string; src: string };

/** Only http(s) and inline image data are rendered; everything else is inert text. */
export function isSafeImageSource(src: string): boolean {
  const value = src.trim();
  if (!value) return false;
  if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[a-z0-9+/=]+$/i.test(value)) return true;
  return /^https?:\/\/[^\s]+$/i.test(value);
}

function isSafeHref(href: string): boolean {
  return /^https?:\/\/[^\s]+$/i.test(href) || /^#[\w-]+$/.test(href);
}

const IMAGE_ONLY = /^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)$/;

/** Parse one line of inline Markdown into safe tokens. */
export function parseInline(source: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern =
    /(`[^`]+`)|(\*\*[^*]+\*\*)|(__[^_]+__)|(\*[^*\s][^*]*\*)|(_[^_\s][^_]*_)|(\[[^\]]+\]\([^)\s]+\))/g;
  let lastIndex = 0;
  for (const match of source.matchAll(pattern)) {
    const index = match.index ?? 0;
    if (index > lastIndex) tokens.push({ type: 'text', text: source.slice(lastIndex, index) });
    const raw = match[0];
    if (raw.startsWith('`')) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('**') || raw.startsWith('__')) {
      tokens.push({ type: 'strong', text: raw.slice(2, -2) });
    } else if (raw.startsWith('*') || raw.startsWith('_')) {
      tokens.push({ type: 'emphasis', text: raw.slice(1, -1) });
    } else {
      const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(raw);
      const href = link?.[2] ?? '';
      if (link && isSafeHref(href)) tokens.push({ type: 'link', text: link[1]!, href });
      else tokens.push({ type: 'text', text: raw });
    }
    lastIndex = index + raw.length;
  }
  if (lastIndex < source.length) tokens.push({ type: 'text', text: source.slice(lastIndex) });
  return tokens.length > 0 ? tokens : [{ type: 'text', text: source }];
}

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  let escaped = false;
  for (const char of trimmed) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (char === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  cells.push(current.trim());
  return cells;
}

const DELIMITER_ROW = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function parseAlignment(line: string): ComparisonTable['align'] {
  return splitRow(line).map((cell) => {
    const left = cell.startsWith(':');
    const right = cell.endsWith(':');
    if (left && right) return 'center';
    if (right) return 'right';
    return 'left';
  });
}

/**
 * Parse a Markdown table starting at `start`. Returns `undefined` when the
 * lines are not actually a table, so callers can fall back to paragraphs.
 */
export function parseTable(
  lines: string[],
  start: number,
): { table: ComparisonTable; next: number } | undefined {
  const header = lines[start];
  const delimiter = lines[start + 1];
  if (header === undefined || delimiter === undefined) return undefined;
  if (!header.includes('|') || !DELIMITER_ROW.test(delimiter)) return undefined;
  const headers = splitRow(header);
  const align = parseAlignment(delimiter);
  if (headers.length !== align.length) return undefined;
  const rows: string[][] = [];
  let next = start + 2;
  while (next < lines.length) {
    const line = lines[next] ?? '';
    if (!line.includes('|') || line.trim() === '') break;
    const cells = splitRow(line);
    // Pad or trim so every row matches the header width; ragged tables from a
    // model still render as a valid grid instead of collapsing.
    rows.push(headers.map((_, index) => cells[index] ?? ''));
    next += 1;
  }
  return { table: { headers, align, rows }, next };
}

/** Parse a comparison answer into renderable blocks. Fences and tables are preserved verbatim. */
export function parseComparisonMarkdown(markdown: string): ComparisonBlock[] {
  const blocks: ComparisonBlock[] = [];
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';
    if (line.trim() === '') {
      index += 1;
      continue;
    }

    const fence = /^\s*```([\w+-]*)/.exec(line);
    if (fence) {
      const language = fence[1] ?? '';
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !/^\s*```/.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '');
        index += 1;
      }
      index += 1; // closing fence
      blocks.push({ type: 'code', language, code: body.join('\n') });
      continue;
    }

    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      const level = Math.min(heading[1]!.length, 4) as 1 | 2 | 3 | 4;
      blocks.push({ type: 'heading', level, tokens: parseInline(heading[2]!.trim()) });
      index += 1;
      continue;
    }

    const image = IMAGE_ONLY.exec(line.trim());
    if (image) {
      const src = image[2] ?? '';
      if (isSafeImageSource(src)) blocks.push({ type: 'image', alt: image[1] ?? '', src });
      else blocks.push({ type: 'paragraph', tokens: parseInline(image[1] ?? '') });
      index += 1;
      continue;
    }

    const table = parseTable(lines, index);
    if (table) {
      blocks.push({ type: 'table', table: table.table });
      index = table.next;
      continue;
    }

    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? '')) {
        quote.push((lines[index] ?? '').replace(/^\s*>\s?/, ''));
        index += 1;
      }
      blocks.push({ type: 'quote', tokens: parseInline(quote.join(' ').trim()) });
      continue;
    }

    const listMatch = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[1]!);
      const items: InlineToken[][] = [];
      while (index < lines.length) {
        const item = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index] ?? '');
        if (!item || /\d/.test(item[1]!) !== ordered) break;
        items.push(parseInline(item[2]!.trim()));
        index += 1;
      }
      blocks.push({ type: 'list', ordered, items });
      continue;
    }

    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (
        current.trim() === '' ||
        /^\s*```/.test(current) ||
        /^#{1,4}\s+/.test(current) ||
        /^\s*>/.test(current) ||
        /^\s*([-*+]|\d+[.)])\s+/.test(current) ||
        IMAGE_ONLY.test(current.trim()) ||
        parseTable(lines, index) !== undefined
      ) {
        break;
      }
      paragraph.push(current.trim());
      index += 1;
    }
    if (paragraph.length > 0) blocks.push({ type: 'paragraph', tokens: parseInline(paragraph.join(' ')) });
    else index += 1;
  }

  return blocks;
}

/** True when an answer contains a table or an image worth showing full-width. */
export function hasVisualContent(blocks: ComparisonBlock[]): boolean {
  return blocks.some((block) => block.type === 'table' || block.type === 'image');
}

export interface ComparisonInsight {
  /** Short rubric label, e.g. `Fastest` or `Most detailed`. */
  label: string;
  /** Model id owning the badge. */
  modelId: string;
  /** Raw value backing the badge (ms or score). */
  value: number;
}

export interface ResultSummary {
  modelId: string;
  durationMs: number;
  scorecard: { clarityScore: number; depthScore: number; concisenessScore: number };
}

/**
 * Pick the standouts across compared answers. Only meaningful winners are
 * returned so a badge means something instead of appearing on every card.
 */
export function summarizeComparison(results: ResultSummary[]): ComparisonInsight[] {
  if (results.length < 2) return [];
  const fastest = results.reduce((best, current) => (current.durationMs < best.durationMs ? current : best));
  const deepest = results.reduce((best, current) =>
    current.scorecard.depthScore > best.scorecard.depthScore ? current : best,
  );
  const clearest = results.reduce((best, current) =>
    current.scorecard.clarityScore > best.scorecard.clarityScore ? current : best,
  );
  const insights: ComparisonInsight[] = [];
  if (fastest.durationMs > 0)
    insights.push({ label: 'Fastest', modelId: fastest.modelId, value: fastest.durationMs });
  if (deepest.scorecard.depthScore > 0)
    insights.push({ label: 'Most detailed', modelId: deepest.modelId, value: deepest.scorecard.depthScore });
  if (clearest.scorecard.clarityScore > 0)
    insights.push({ label: 'Clearest', modelId: clearest.modelId, value: clearest.scorecard.clarityScore });
  return insights;
}

/** `420` -> `420 ms`, `1450` -> `1.5 s`: compact latency copy for narrow cards. */
export function formatLatency(durationMs: number): string {
  const value = Math.max(0, Math.round(durationMs));
  if (value < 1000) return `${value} ms`;
  return `${(value / 1000).toFixed(value < 10_000 ? 1 : 0)} s`;
}

/** Average score used for the header chips. */
export function overallScore(scorecard: ResultSummary['scorecard']): number {
  return Math.round(
    (scorecard.clarityScore + scorecard.depthScore + scorecard.concisenessScore) / 3,
  );
}
