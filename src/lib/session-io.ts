/**
 * Kavora session I/O helpers.
 *
 * Thin DOM-facing layer on top of the pure session-export engine:
 * build a Markdown export payload for a single thread and download it.
 * (JSON export/import was removed; Markdown is the only export format.)
 */

import {
  createExportedSession,
  exportSessionToMarkdown,
  getExportFilename,
  type SessionInput,
} from '@/lib/session-export';

export interface BuiltExport {
  filename: string;
  content: string;
  mimeType: string;
}

/** Build a downloadable Markdown export payload for a single thread/session. */
export function buildMarkdownExport(input: SessionInput): BuiltExport {
  const session = createExportedSession(input);
  return {
    filename: getExportFilename(session.thread.title, 'md'),
    content: exportSessionToMarkdown(session),
    mimeType: 'text/markdown; charset=utf-8',
  };
}

/** Trigger a browser download for a text payload. */
export function downloadTextFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
