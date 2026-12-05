import { decodeXmlEntities, htmlToText, type ExtractResult, xmlBodyText } from '@/server/attachments/text';
import { readZipDirectory, readZipEntry, ZIP_LIMITS, type ZipEntry } from '@/server/attachments/zip';

function entryMap(buffer: Buffer): Map<string, ZipEntry> {
  const entries = readZipDirectory(buffer);
  return new Map(entries.filter((entry) => !entry.isDirectory).map((entry) => [entry.name, entry]));
}

function readTextPart(buffer: Buffer, entries: Map<string, ZipEntry>, name: string): string {
  const entry = entries.get(name);
  if (!entry) return '';
  try {
    return readZipEntry(buffer, entry).toString('utf8');
  } catch {
    return '';
  }
}

function sortedByNumber(entries: Map<string, ZipEntry>, pattern: RegExp): Array<{ name: string; entry: ZipEntry; index: number }> {
  const matches: Array<{ name: string; entry: ZipEntry; index: number }> = [];
  for (const [name, entry] of entries) {
    const match = pattern.exec(name);
    if (!match) continue;
    matches.push({ name, entry, index: Number.parseInt(match[1] ?? '0', 10) });
  }
  return matches.sort((left, right) => left.index - right.index);
}

/** WordprocessingML: body, headers, footers, footnotes, endnotes, comments. */
export function extractDocx(buffer: Buffer): ExtractResult {
  const entries = entryMap(buffer);
  const parts: Array<{ name: string; label: string }> = [
    { name: 'word/document.xml', label: 'Body' },
    ...sortedByNumber(entries, /^word\/header(\d*)\.xml$/).map((part) => ({ name: part.name, label: `Header ${part.index || 1}` })),
    ...sortedByNumber(entries, /^word\/footer(\d*)\.xml$/).map((part) => ({ name: part.name, label: `Footer ${part.index || 1}` })),
    { name: 'word/footnotes.xml', label: 'Footnotes' },
    { name: 'word/endnotes.xml', label: 'Endnotes' },
    { name: 'word/comments.xml', label: 'Comments' },
  ];
  const blocks: string[] = [];
  const provenance: ExtractResult['provenance'] = [];
  for (const part of parts) {
    const text = xmlBodyText(readTextPart(buffer, entries, part.name));
    if (!text) continue;
    blocks.push(`[${part.label}]\n${text}`);
    provenance.push({ label: part.label, kind: 'docx-part' });
  }
  return { content: blocks.join('\n\n'), provenance };
}

function presentationText(xml: string): string {
  return xmlBodyText(xml)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n');
}

/** PresentationML: slides in order, then speaker notes. */
export function extractPptx(buffer: Buffer): ExtractResult {
  const entries = entryMap(buffer);
  const slides = sortedByNumber(entries, /^ppt\/slides\/slide(\d+)\.xml$/);
  const notes = new Map<number, string>();
  for (const note of sortedByNumber(entries, /^ppt\/notesSlides\/notesSlide(\d+)\.xml$/)) {
    notes.set(note.index, presentationText(readTextPart(buffer, entries, note.name)));
  }
  const blocks: string[] = [];
  const provenance: ExtractResult['provenance'] = [];
  slides.forEach((slide, position) => {
    const index = position + 1;
    const text = presentationText(readTextPart(buffer, entries, slide.name));
    const note = notes.get(slide.index) ?? notes.get(index) ?? '';
    if (!text && !note) return;
    blocks.push(`## Slide ${index}\n${text}${note ? `\n\n[Speaker notes]\n${note}` : ''}`);
    provenance.push({ label: `Slide ${index}`, index, kind: 'slide' });
  });
  return { content: blocks.join('\n\n'), provenance, slideCount: slides.length || undefined };
}

function firstMatch(xml: string, pattern: RegExp): string | undefined {
  return pattern.exec(xml)?.[1];
}

function allMatches(xml: string, pattern: RegExp): string[] {
  const values: string[] = [];
  for (const match of xml.matchAll(pattern)) values.push(match[1] ?? '');
  return values;
}

function columnIndex(reference: string): number {
  const letters = /^[A-Z]+/i.exec(reference)?.[0]?.toUpperCase() ?? 'A';
  let index = 0;
  for (const letter of letters) index = index * 26 + (letter.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

function workbookSheets(buffer: Buffer, entries: Map<string, ZipEntry>): Array<{ name: string; path: string }> {
  const workbook = readTextPart(buffer, entries, 'xl/workbook.xml');
  const rels = readTextPart(buffer, entries, 'xl/_rels/workbook.xml.rels');
  const targets = new Map<string, string>();
  for (const match of rels.matchAll(/<Relationship\b[^>]*\bId="([^"]+)"[^>]*\bTarget="([^"]+)"[^>]*\/?>/g)) {
    targets.set(match[1]!, match[2]!);
  }
  const sheets: Array<{ name: string; path: string }> = [];
  for (const match of workbook.matchAll(/<sheet\b[^>]*\bname="([^"]+)"[^>]*\br:id="([^"]+)"[^>]*\/?>/g)) {
    const target = targets.get(match[2]!);
    if (!target) continue;
    const normalized = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
    sheets.push({ name: decodeXmlEntities(match[1]!), path: normalized });
  }
  if (sheets.length) return sheets;
  return sortedByNumber(entries, /^xl\/worksheets\/sheet(\d+)\.xml$/).map((sheet, index) => ({
    name: `Sheet ${index + 1}`,
    path: sheet.name,
  }));
}

/** SpreadsheetML: one TSV block per sheet with cell references preserved. */
export function extractXlsx(buffer: Buffer): ExtractResult {
  const entries = entryMap(buffer);
  const sharedXml = readTextPart(buffer, entries, 'xl/sharedStrings.xml');
  const shared = allMatches(sharedXml, /<si\b[^>]*>([\s\S]*?)<\/si>/g).map((item) =>
    allMatches(item, /<t\b[^>]*>([\s\S]*?)<\/t>/g).map(decodeXmlEntities).join(''),
  );
  const sheets = workbookSheets(buffer, entries);
  const blocks: string[] = [];
  const provenance: ExtractResult['provenance'] = [];
  const sheetNames: string[] = [];
  for (const sheet of sheets) {
    const xml = readTextPart(buffer, entries, sheet.path);
    if (!xml) continue;
    sheetNames.push(sheet.name);
    const rows: string[] = [];
    const rowMatches = xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g);
    let rowCount = 0;
    for (const rowMatch of rowMatches) {
      rowCount += 1;
      if (rowCount > 4_000) break;
      const cells: string[] = [];
      for (const cellMatch of rowMatch[1]!.matchAll(/<c\b([^>]*)>([\s\S]*?)<\/c>/g)) {
        const attributes = cellMatch[1] ?? '';
        const body = cellMatch[2] ?? '';
        const reference = /\br="([^"]+)"/.exec(attributes)?.[1] ?? 'A1';
        const type = /\bt="([^"]+)"/.exec(attributes)?.[1];
        const raw = firstMatch(body, /<v\b[^>]*>([\s\S]*?)<\/v>/) ?? '';
        let value = raw;
        if (type === 's') value = shared[Number.parseInt(raw, 10)] ?? '';
        else if (type === 'inlineStr') value = allMatches(body, /<t\b[^>]*>([\s\S]*?)<\/t>/g).map(decodeXmlEntities).join('');
        else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
        else value = decodeXmlEntities(raw);
        const formula = firstMatch(body, /<f\b[^>]*>([\s\S]*?)<\/f>/);
        if (formula) value = `${value} (=${decodeXmlEntities(formula)})`;
        const column = Math.min(119, columnIndex(reference));
        cells[column] = value.replace(/[\t\n]+/g, ' ').trim();
      }
      if (cells.some((cell) => cell !== undefined && cell !== '')) {
        rows.push(cells.map((cell) => cell ?? '').join('\t').replace(/\t+$/g, ''));
      }
      if (rows.join('\n').length > 120_000) break;
    }
    if (rows.length) {
      blocks.push(`## Sheet: ${sheet.name}\n${rows.join('\n')}`);
      provenance.push({ label: `Sheet: ${sheet.name}`, kind: 'sheet' });
    }
  }
  return { content: blocks.join('\n\n'), provenance, sheetNames: sheetNames.length ? sheetNames : undefined };
}

/** OpenDocument text/spreadsheet/presentation body text. */
export function extractOdf(buffer: Buffer): ExtractResult {
  const entries = entryMap(buffer);
  const content = xmlBodyText(readTextPart(buffer, entries, 'content.xml'));
  const metadata = xmlBodyText(readTextPart(buffer, entries, 'meta.xml'));
  const blocks = [metadata, content].filter(Boolean);
  return {
    content: blocks.join('\n\n'),
    provenance: blocks.length ? [{ label: 'OpenDocument content', kind: 'odf' }] : [],
  };
}

function resolveRelative(basePath: string, relative: string): string {
  const base = basePath.split('/').slice(0, -1);
  const parts = relative.split('/');
  for (const part of parts) {
    if (part === '..') base.pop();
    else if (part !== '.' && part !== '') base.push(part);
  }
  return base.join('/');
}

/** EPUB: spine-ordered XHTML chapters. */
export function extractEpub(buffer: Buffer): ExtractResult {
  const entries = entryMap(buffer);
  const container = readTextPart(buffer, entries, 'META-INF/container.xml');
  const opfPath = /<rootfile\b[^>]*\bfull-path="([^"]+)"/.exec(container)?.[1] ?? [...entries.keys()].find((name) => name.endsWith('.opf'));
  const chapters: string[] = [];
  const provenance: ExtractResult['provenance'] = [];
  if (opfPath) {
    const opf = readTextPart(buffer, entries, opfPath);
    const manifest = new Map<string, string>();
    for (const match of opf.matchAll(/<item\b[^>]*\bid="([^"]+)"[^>]*\bhref="([^"]+)"[^>]*>/g)) {
      manifest.set(match[1]!, resolveRelative(opfPath, decodeURIComponent(match[2]!)));
    }
    const spine = allMatches(opf, /<itemref\b[^>]*\bidref="([^"]+)"[^>]*\/?>/g);
    for (const idref of spine) {
      const path = manifest.get(idref);
      if (!path) continue;
      const text = htmlToText(readTextPart(buffer, entries, path));
      if (!text) continue;
      chapters.push(`## ${path.split('/').at(-1)}\n${text}`);
      provenance.push({ label: path, kind: 'chapter' });
    }
  }
  if (!chapters.length) {
    for (const [name, entry] of entries) {
      if (!/\.(xhtml|html|htm)$/i.test(name)) continue;
      const text = htmlToText(readTextPart(buffer, entries, name));
      if (!text) continue;
      chapters.push(text);
      provenance.push({ label: name, kind: 'chapter' });
      if (chapters.length >= 20) break;
    }
  }
  return { content: chapters.join('\n\n'), provenance, entryCount: entries.size };
}

const ARCHIVE_TEXT_EXTENSION = /\.(txt|md|markdown|json|jsonl|ndjson|csv|tsv|xml|ya?ml|html?|css|js|jsx|mjs|cjs|ts|tsx|py|java|go|rs|rb|php|sql|sh|bash|toml|ini|cfg|conf|log|tex)$/i;

/** ZIP: a bounded listing plus readable text files inside. */
export function extractZipArchive(buffer: Buffer): ExtractResult {
  const entries = readZipDirectory(buffer);
  const files = entries.filter((entry) => !entry.isDirectory);
  const listing = files.slice(0, 200).map((entry) => `${entry.name} (${entry.uncompressedSize} bytes)`);
  const blocks: string[] = [`Archive contents (${files.length} files):\n${listing.join('\n')}`];
  const provenance: ExtractResult['provenance'] = [{ label: 'Archive listing', kind: 'archive' }];
  let total = 0;
  for (const entry of files) {
    if (total >= ZIP_LIMITS.maxTextChars || provenance.length > ZIP_LIMITS.maxTextEntries) break;
    if (entry.encrypted || !ARCHIVE_TEXT_EXTENSION.test(entry.name) || entry.uncompressedSize > 2_000_000) continue;
    try {
      const content = readZipEntry(buffer, entry).toString('utf8');
      const remaining = ZIP_LIMITS.maxTextChars - total;
      const slice = content.slice(0, remaining);
      blocks.push(`--- ${entry.name} ---\n${slice}`);
      provenance.push({ label: entry.name, kind: 'archive-entry' });
      total += slice.length;
    } catch {
      // A single unreadable entry never hides the rest of the archive.
    }
  }
  return { content: blocks.join('\n\n'), provenance, entryCount: files.length };
}
