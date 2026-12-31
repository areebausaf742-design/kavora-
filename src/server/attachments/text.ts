import type { AttachmentProvenance } from '@/features/attachments/contracts';
import {
  replaceHtmlComments,
  replacePairedElements,
  replaceSelfClosingTags,
  replaceTags,
} from '@/lib/html-tags';

export type ExtractResult = {
  content: string;
  provenance: AttachmentProvenance[];
  truncated?: boolean;
  pageCount?: number;
  slideCount?: number;
  sheetNames?: string[];
  entryCount?: number;
};

const TEXT_DECODER = new TextDecoder('utf-8', { fatal: false });

/** Decode a text file, preferring a BOM and refusing binary payloads. */
export function decodeTextBytes(bytes: Buffer): { text: string; binary: boolean } {
  let text: string;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    text = TEXT_DECODER.decode(bytes.subarray(3));
  } else if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    text = bytes.subarray(2).toString('utf16le');
  } else if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const swapped = Buffer.from(bytes.subarray(2));
    swapped.swap16();
    text = swapped.toString('utf16le');
  } else {
    text = TEXT_DECODER.decode(bytes);
  }
  const sample = text.slice(0, 16_384);
  let controls = 0;
  for (const character of sample) {
    const code = character.codePointAt(0) ?? 0;
    if (code === 0) return { text: '', binary: true };
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d && code !== 0x0c)
      controls += 1;
  }
  if (sample.length > 0 && controls / sample.length > 0.02) return { text: '', binary: true };
  return { text: text.replace(/\r\n/g, '\n'), binary: false };
}

const XML_ENTITY: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

export function decodeXmlEntities(value: string): string {
  return value.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, entity: string) => {
    if (entity.startsWith('#x') || entity.startsWith('#X')) {
      const code = Number.parseInt(entity.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    if (entity.startsWith('#')) {
      const code = Number.parseInt(entity.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return XML_ENTITY[entity] ?? match;
  });
}

function tidyText(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[\t ]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Self-closing OOXML/ODF elements and the whitespace they stand for. */
const XML_BREAK_ELEMENTS: ReadonlyArray<readonly [readonly string[], string]> = [
  [['w:tab', 'w:ptab', 'text:s', 'text:tab'], '\t'],
  [['w:br', 'w:cr', 'a:br', 'text:line-break'], '\n'],
];

/** Read OOXML/ODF body text while keeping paragraph and table structure. */
export function xmlBodyText(xml: string): string {
  const withBreaks = XML_BREAK_ELEMENTS.reduce(
    (text, [names, replacement]) => replaceSelfClosingTags(text, names, replacement),
    xml,
  )
    .replace(/<\/(w:p|a:p|text:p|text:h)>/gi, '\n')
    .replace(/<\/(w:tr|a:tr|text:table-row)>/gi, '\n')
    .replace(/<\/(w:tc|a:tc|text:table-cell)>/gi, '\t');
  const text = replaceTags(replacePairedElements(withBreaks, ['w:delText'], ''), '');
  return tidyText(decodeXmlEntities(text));
}

/** Strip markup from HTML/EPUB content, keeping readable blocks. */
export function htmlToText(html: string): string {
  const body = replaceTags(
    replaceHtmlComments(replacePairedElements(html, ['script', 'style'], ' '), ' ')
      .replace(/<\/(p|div|h[1-6]|li|tr|section|article|blockquote)>/gi, '\n')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/t[dh]>/gi, '\t'),
    ' ',
  );
  return tidyText(decodeXmlEntities(body).replace(/[ \t]{2,}/g, ' '));
}

/** Decode the plain-text payload of an RTF document. */
export function rtfToText(rtf: string): string {
  let text = '';
  for (let index = 0; index < rtf.length; index += 1) {
    const character = rtf[index]!;
    if (character === '\\') {
      const next = rtf[index + 1];
      if (next === "'") {
        const hex = rtf.slice(index + 2, index + 4);
        const code = Number.parseInt(hex, 16);
        if (Number.isFinite(code)) {
          text += String.fromCharCode(code);
          index += 3;
          continue;
        }
      }
      if (next === 'u') {
        const match = /^u(-?\d+)\s?\??/.exec(rtf.slice(index + 1));
        if (match) {
          const code = Number.parseInt(match[1]!, 10);
          text += String.fromCharCode(code < 0 ? code + 65_536 : code);
          index += match[0].length;
          continue;
        }
      }
      const word = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(index + 1));
      if (word) {
        if (word[1] === 'par' || word[1] === 'line') text += '\n';
        else if (word[1] === 'tab') text += '\t';
        index += word[0].length;
        continue;
      }
      if (next === '\\' || next === '{' || next === '}') {
        text += next;
        index += 1;
        continue;
      }
    } else if (character === '{' || character === '}') {
      continue;
    } else {
      text += character;
    }
  }
  return tidyText(text);
}

function isPrintable(code: number): boolean {
  return (code >= 0x20 && code <= 0x7e) || code === 0x09 || code === 0x0a || code === 0x0d;
}

/**
 * Best-effort text recovery from legacy OLE binaries (.doc/.ppt/.xls). The
 * printable runs are labelled as best-effort so the model never treats noisy
 * fragments as verified content.
 */
export function printableStrings(bytes: Buffer, maxChars = 120_000): string {
  const runs: string[] = [];
  let ascii = '';
  let utf16: number[] = [];
  const flushAscii = () => {
    if (ascii.trim().length >= 6) runs.push(ascii.trim());
    ascii = '';
  };
  const flushUtf16 = () => {
    if (utf16.length >= 4) runs.push(String.fromCharCode(...utf16).trim());
    utf16 = [];
  };
  for (let index = 0; index + 1 < bytes.length; index += 1) {
    const char = bytes[index]!;
    if (isPrintable(char)) ascii += String.fromCharCode(char);
    else flushAscii();
    const pair = char | (bytes[index + 1]! << 8);
    if (isPrintable(pair) || (pair >= 0xa0 && pair <= 0x2fff)) {
      utf16.push(pair);
      index += 1;
    } else {
      flushUtf16();
    }
    if (runs.length > 4_000) break;
  }
  flushAscii();
  flushUtf16();
  const seen = new Set<string>();
  const lines: string[] = [];
  let size = 0;
  for (const run of runs) {
    const line = run.replace(/\s+/g, ' ').trim();
    if (line.length < 6 || seen.has(line)) continue;
    if (!/[A-Za-z]{3}/.test(line)) continue;
    seen.add(line);
    lines.push(line);
    size += line.length + 1;
    if (size >= maxChars) break;
  }
  return lines.join('\n');
}
