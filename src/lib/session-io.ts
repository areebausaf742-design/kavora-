/**
 * Kavora session I/O helpers.
 *
 * Thin DOM-facing layer on top of the pure session-export engine:
 * build export payloads, download them as files, and parse imported
 * JSON backups (single sessions, arrays, or full-workspace exports).
 */

import {
  createExportedSession,
  exportSessionToJson,
  exportSessionToMarkdown,
  getExportFilename,
  parseSessionJson,
  type ExportedSession,
  type SessionInput,
} from '@/lib/session-export';

export type ExportFormat = 'markdown' | 'json';

export interface BuiltExport {
  filename: string;
  content: string;
  mimeType: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Build a downloadable export payload for a single thread/session. */
export function buildSessionExport(input: SessionInput, format: ExportFormat): BuiltExport {
  const session = createExportedSession(input);
  if (format === 'markdown') {
    return {
      filename: getExportFilename(session.thread.title, 'md'),
      content: exportSessionToMarkdown(session),
      mimeType: 'text/markdown; charset=utf-8',
    };
  }
  return {
    filename: getExportFilename(session.thread.title, 'json'),
    content: exportSessionToJson(session),
    mimeType: 'application/json; charset=utf-8',
  };
}

/** Serialize every session in the workspace into one importable JSON backup. */
export function buildWorkspaceExport(sessions: readonly ExportedSession[]): string {
  return `${JSON.stringify(
    { version: 1, exportedAt: new Date().toISOString(), sessions },
    null,
    2,
  )}\n`;
}

/**
 * Parse an imported JSON payload into validated sessions. Accepts a single
 * exported session, an array of sessions, or a full-workspace export
 * ({ version, exportedAt, sessions }). Returns null when anything is invalid.
 */
export function parseImportedSessions(raw: string): ExportedSession[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const candidates: unknown[] = Array.isArray(parsed)
    ? parsed
    : isRecord(parsed) && Array.isArray(parsed.sessions)
      ? parsed.sessions
      : [parsed];
  if (candidates.length === 0) return null;
  const sessions: ExportedSession[] = [];
  for (const candidate of candidates) {
    if (!isRecord(candidate)) return null;
    const session = parseSessionJson(JSON.stringify(candidate));
    if (!session) return null;
    sessions.push(session);
  }
  return sessions;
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

/** Read a File as text (File.text with a FileReader fallback for jsdom). */
export function readTextFile(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file.'));
    reader.readAsText(file);
  });
}

/** Map any exported model id onto the ids the workspace UI understands. */
export function toWorkspaceModelId(modelId: string): string {
  if (modelId === 'pro' || modelId === 'kavora-pro') return 'pro';
  if (modelId === 'light' || modelId === 'kavora-light') return 'light';
  return 'kavora';
}
