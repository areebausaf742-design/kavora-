import { extensionOf, type AttachmentKind } from '@/features/attachments/contracts';
import { readZip, xmlText, UnsafeArchiveError } from './binary';

const MAX_EXTRACTED_CHARS = 240_000;
const TEXT_EXTENSIONS = new Set(['.txt','.md','.markdown','.csv','.json','.xml','.yaml','.yml','.html','.css','.js','.jsx','.ts','.tsx','.py','.java','.go','.rs','.rb','.php','.sql','.sh','.toml','.ini','.log']);
const IMAGE_EXTENSIONS = new Set(['.png','.jpg','.jpeg','.webp','.gif']);

export type ExtractedFile = {
  content: string;
  references: Array<{ label: string; index?: number }>;
  embeddedImages: Array<{ name: string; mimeType: string; dataUrl: string }>;
  warnings: string[];
  scanned: boolean;
};

function limited(value: string): string { return value.replace(/\u0000/g, '').slice(0, MAX_EXTRACTED_CHARS); }
function imageMime(name: string): string { const ext = extensionOf(name); return ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : `image/${ext.slice(1)}`; }
function dataUrl(name: string, bytes: Buffer): string { return `data:${imageMime(name)};base64,${bytes.toString('base64')}`; }

function extractPdf(bytes: Buffer): ExtractedFile {
  if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-'))) throw new Error('The PDF signature is invalid.');
  const source = bytes.toString('latin1');
  if (!source.includes('%%EOF')) throw new Error('The PDF is truncated or corrupted.');
  const pages = source.split(/\/Type\s*\/Page\b/).slice(1);
  const references: ExtractedFile['references'] = [];
  const text: string[] = [];
  pages.forEach((page, pageIndex) => {
    const tokens: string[] = [];
    for (const match of page.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj|\[(.*?)\]\s*TJ/gs)) {
      const raw = match[0];
      for (const token of raw.matchAll(/\((.*?)\)/gs)) tokens.push(token[1]!.replace(/\\([()\\])/g, '$1').replace(/\\n/g, '\n'));
    }
    const value = tokens.join(' ').replace(/\s+/g, ' ').trim();
    references.push({ label: `Page ${pageIndex + 1}`, index: pageIndex + 1 });
    if (value) text.push(`[Page ${pageIndex + 1}]\n${value}`);
  });
  const content = limited(text.join('\n\n'));
  return { content, references, embeddedImages: [], warnings: content ? [] : ['No selectable text was found. The provider must use PDF vision/OCR fallback.'], scanned: !content };
}

function extractPptx(bytes: Buffer): ExtractedFile {
  const entries = readZip(bytes);
  const slides = entries.filter((entry) => /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name)).sort((a,b) => Number(a.name.match(/\d+/)?.[0]) - Number(b.name.match(/\d+/)?.[0]));
  if (!slides.length) throw new Error('The presentation contains no readable slides.');
  const content = slides.map((slide, index) => `[Slide ${index + 1}]\n${xmlText(slide.bytes.toString('utf8')) || '(No text; inspect slide images.)'}`).join('\n\n');
  const embeddedImages = entries.filter((entry) => /^ppt\/media\//i.test(entry.name) && IMAGE_EXTENSIONS.has(extensionOf(entry.name))).slice(0, 40).map((entry) => ({ name: entry.name, mimeType: imageMime(entry.name), dataUrl: dataUrl(entry.name, entry.bytes) }));
  return { content: limited(content), references: slides.map((_, index) => ({ label: `Slide ${index + 1}`, index: index + 1 })), embeddedImages, warnings: [], scanned: false };
}

function extractZip(bytes: Buffer, depth: number): ExtractedFile {
  if (depth > 2) throw new UnsafeArchiveError('Nested ZIP depth exceeds the limit of 2.');
  const entries = readZip(bytes);
  const sections: string[] = [];
  const references: ExtractedFile['references'] = [];
  const embeddedImages: ExtractedFile['embeddedImages'] = [];
  const warnings: string[] = [];
  for (const entry of entries) {
    const ext = extensionOf(entry.name);
    references.push({ label: entry.name });
    try {
      if (TEXT_EXTENSIONS.has(ext)) sections.push(`[ZIP entry: ${entry.name}]\n${limited(entry.bytes.toString('utf8'))}`);
      else if (IMAGE_EXTENSIONS.has(ext)) embeddedImages.push({ name: entry.name, mimeType: imageMime(entry.name), dataUrl: dataUrl(entry.name, entry.bytes) });
      else if (ext === '.pdf') sections.push(`[ZIP entry: ${entry.name}]\n${extractPdf(entry.bytes).content}`);
      else if (ext === '.pptx') sections.push(`[ZIP entry: ${entry.name}]\n${extractPptx(entry.bytes).content}`);
      else if (ext === '.zip') sections.push(`[ZIP entry: ${entry.name}]\n${extractZip(entry.bytes, depth + 1).content}`);
      else warnings.push(`${entry.name} was listed but not extracted because its format is unsupported inside ZIP.`);
    } catch (error) { warnings.push(`${entry.name}: ${error instanceof Error ? error.message : 'Unreadable entry.'}`); }
    if (sections.join('').length >= MAX_EXTRACTED_CHARS) break;
  }
  return { content: limited(sections.join('\n\n')), references, embeddedImages: embeddedImages.slice(0, 40), warnings, scanned: false };
}

export function verifyFileSignature(bytes: Buffer, kind: AttachmentKind): void {
  const starts = (...values: number[]) => values.every((value, index) => bytes[index] === value);
  const valid = kind === 'image' ? (starts(0x89,0x50,0x4e,0x47) || starts(0xff,0xd8,0xff) || bytes.subarray(0,6).toString('ascii').startsWith('GIF8') || bytes.subarray(0,4).toString('ascii') === 'RIFF')
    : kind === 'pdf' ? bytes.subarray(0,5).toString('ascii') === '%PDF-'
    : kind === 'presentation' || kind === 'archive' ? starts(0x50,0x4b,0x03,0x04)
    : true;
  if (!valid) throw new Error('The file contents do not match the declared file type.');
}

export function extractFile(name: string, kind: AttachmentKind, bytes: Buffer): ExtractedFile {
  verifyFileSignature(bytes, kind);
  if (kind === 'image') return { content: '', references: [{ label: name }], embeddedImages: [{ name, mimeType: imageMime(name), dataUrl: dataUrl(name, bytes) }], warnings: [], scanned: true };
  if (kind === 'pdf') return extractPdf(bytes);
  if (kind === 'presentation') {
    if (extensionOf(name) === '.ppt') throw new Error('Legacy binary PPT is not safely extractable. Convert it to PPTX.');
    return extractPptx(bytes);
  }
  if (kind === 'archive') return extractZip(bytes, 0);
  if (kind === 'text') return { content: limited(bytes.toString('utf8')), references: [{ label: name }], embeddedImages: [], warnings: [], scanned: false };
  throw new Error(`${name} requires a supported document extractor.`);
}
