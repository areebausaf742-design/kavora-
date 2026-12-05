import type { ExtractResult } from '@/server/attachments/text';

/** Hard ceiling on pages read from one PDF (the rest is reported as truncated). */
export const MAX_PDF_PAGES = 120;
export const PDF_EXTRACTION_TIMEOUT_MS = 25_000;

type PdfTextItem = { str?: string; transform?: number[]; hasEOL?: boolean };

function itemsToText(items: PdfTextItem[]): string {
  let text = '';
  let previousEnd = 0;
  for (const item of items) {
    const value = typeof item.str === 'string' ? item.str : '';
    if (!value) {
      if (item.hasEOL) text += '\n';
      continue;
    }
    const x = item.transform?.[4] ?? 0;
    if (text && !text.endsWith('\n') && x - previousEnd > 12) text += ' ';
    text += value;
    previousEnd = x + value.length * 5;
    if (item.hasEOL) text += '\n';
  }
  return text;
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Extract page-aware text from a PDF using the bundled PDF.js legacy build. */
export async function extractPdf(buffer: Buffer): Promise<ExtractResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    disableFontFace: true,
    useSystemFonts: true,
    stopAtErrors: false,
    verbosity: 0,
  });
  const document = await withTimeout(
    loadingTask.promise,
    PDF_EXTRACTION_TIMEOUT_MS,
    'PDF text extraction timed out.',
  );
  try {
    const pageCount = document.numPages;
    const pageLimit = Math.min(pageCount, MAX_PDF_PAGES);
    const blocks: string[] = [];
    const provenance: ExtractResult['provenance'] = [];
    for (let pageNumber = 1; pageNumber <= pageLimit; pageNumber += 1) {
      const page = await withTimeout(
        document.getPage(pageNumber),
        PDF_EXTRACTION_TIMEOUT_MS,
        'PDF text extraction timed out.',
      );
      const content = await withTimeout(
        page.getTextContent(),
        PDF_EXTRACTION_TIMEOUT_MS,
        'PDF text extraction timed out.',
      );
      const text = itemsToText(content.items as PdfTextItem[]).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
      if (text) {
        blocks.push(`## Page ${pageNumber}\n${text}`);
        provenance.push({ label: `Page ${pageNumber}`, index: pageNumber, kind: 'pdf-page' });
      }
    }
    return {
      content: blocks.join('\n\n'),
      provenance,
      pageCount,
      truncated: pageCount > pageLimit,
    };
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}
