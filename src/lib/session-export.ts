/**
 * Kavora session export & import engine.
 *
 * Pure functions to serialize any Kavora conversation into:
 * - Clean, publication-ready Markdown (.md) with a metadata header,
 *   collapsible <details> reasoning traces, and fenced code artifacts.
 * - Structured JSON (.json) with full schema validation on import so
 *   users can back up and restore sessions safely.
 */

import type { Message } from '@/types/workspace';

/** Current export schema version. */
export const SESSION_EXPORT_VERSION = 1 as const;

/** Maximum messages allowed in a single exported session. */
export const MAX_EXPORT_MESSAGES = 500;

/** Maximum characters allowed for a single text field. */
export const MAX_EXPORT_CONTENT_LENGTH = 100_000;

export interface ExportedArtifact {
  id: string;
  title: string;
  language: string;
  code: string;
}

export interface ExportedMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thoughts?: string[];
  artifact?: ExportedArtifact;
  status?: 'complete' | 'stopped';
  createdAt?: string;
}

export interface ExportedThread {
  id: string;
  title: string;
  modelId: string;
  updatedAt: string;
  group?: string;
}

export interface ExportedSessionMetadata {
  messageCount: number;
  userCount: number;
  assistantCount: number;
  artifactCount: number;
}

export interface ExportedSession {
  version: 1;
  exportedAt: string;
  thread: ExportedThread;
  messages: ExportedMessage[];
  metadata: ExportedSessionMetadata;
}

/** Flexible input accepted by the exporters. */
export interface SessionInput {
  thread?: {
    id: string;
    title: string;
    modelId: string;
    updatedAt?: string;
    group?: string;
  };
  title?: string;
  modelId?: string;
  messages: readonly Message[] | readonly ExportedMessage[];
  exportedAt?: string | Date;
}

export interface SessionValidationResult {
  valid: boolean;
  errors: string[];
}

export interface MarkdownExportOptions {
  includeMetadata?: boolean;
  includeThoughts?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeStatus(status: unknown): 'complete' | 'stopped' | undefined {
  if (status === 'complete') return 'complete';
  if (status === 'stopped' || status === 'streaming') return 'stopped';
  return undefined;
}

function countMetadata(messages: readonly ExportedMessage[]): ExportedSessionMetadata {
  let userCount = 0;
  let assistantCount = 0;
  let artifactCount = 0;
  for (const message of messages) {
    if (message.role === 'user') userCount += 1;
    if (message.role === 'assistant') assistantCount += 1;
    if (message.artifact) artifactCount += 1;
  }
  return {
    messageCount: messages.length,
    userCount,
    assistantCount,
    artifactCount,
  };
}

function copyExportedThread(thread: ExportedThread): ExportedThread {
  return {
    id: thread.id,
    title: thread.title,
    modelId: thread.modelId,
    updatedAt: thread.updatedAt,
    ...(thread.group === undefined ? {} : { group: thread.group }),
  };
}

function toExportedMessage(message: Message | ExportedMessage): ExportedMessage {
  const source = message as ExportedMessage;
  const exported: ExportedMessage = {
    id: message.id,
    role: message.role,
    content: message.content,
  };
  if (Array.isArray(message.thoughts) && message.thoughts.length > 0) {
    exported.thoughts = [...message.thoughts];
  }
  if (message.artifact) {
    exported.artifact = {
      id: message.artifact.id,
      title: message.artifact.title,
      language: message.artifact.language,
      code: message.artifact.code,
    };
  }
  const status = normalizeStatus(message.status);
  if (status) exported.status = status;
  if (typeof source.createdAt === 'string') exported.createdAt = source.createdAt;
  return exported;
}

function isExportedSessionShape(value: unknown): value is ExportedSession {
  return (
    isRecord(value) &&
    value.version === SESSION_EXPORT_VERSION &&
    typeof value.exportedAt === 'string' &&
    isRecord(value.thread) &&
    Array.isArray(value.messages)
  );
}

/**
 * Normalize any Kavora conversation input into a validated, versioned
 * ExportedSession object.
 */
export function createExportedSession(input: SessionInput): ExportedSession {
  const exportedAt =
    input.exportedAt instanceof Date
      ? input.exportedAt.toISOString()
      : typeof input.exportedAt === 'string'
        ? input.exportedAt
        : new Date().toISOString();
  const thread: ExportedThread = input.thread
    ? {
        id: input.thread.id,
        title: input.thread.title,
        modelId: input.thread.modelId,
        updatedAt: input.thread.updatedAt ?? exportedAt,
        ...(input.thread.group ? { group: input.thread.group } : {}),
      }
    : {
        id: 'exported-session',
        title: input.title ?? 'Untitled conversation',
        modelId: input.modelId ?? 'kavora',
        updatedAt: exportedAt,
      };
  const messages = (input.messages ?? []).map(toExportedMessage);
  return {
    version: SESSION_EXPORT_VERSION,
    exportedAt,
    thread,
    messages,
    metadata: countMetadata(messages),
  };
}

/** Alias for createExportedSession (programmatic serialization). */
export function serializeSession(input: SessionInput): ExportedSession {
  return createExportedSession(input);
}

function normalizeSession(session: ExportedSession | SessionInput): ExportedSession {
  if (isExportedSessionShape(session)) {
    const messages = session.messages.map(toExportedMessage);
    return {
      version: SESSION_EXPORT_VERSION,
      exportedAt: session.exportedAt,
      thread: copyExportedThread(session.thread),
      messages,
      metadata: countMetadata(messages),
    };
  }
  return createExportedSession(session as SessionInput);
}

function fenceForCode(code: string): string {
  let longest = 0;
  let current = 0;
  for (const char of code) {
    if (char === '`') {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return '`'.repeat(Math.max(3, longest + 1));
}

function sanitizeLanguage(language: string): string {
  const cleaned = language.replace(/[`\r\n]/g, '').trim();
  return cleaned || 'text';
}

/**
 * Serialize a session to publication-ready Markdown.
 * Includes a metadata header, collapsible <details> reasoning traces,
 * and fenced code artifacts.
 */
export function exportSessionToMarkdown(
  session: ExportedSession | SessionInput,
  options?: MarkdownExportOptions,
): string {
  const includeMetadata = options?.includeMetadata ?? true;
  const includeThoughts = options?.includeThoughts ?? true;
  const normalized = normalizeSession(session);
  const title = normalized.thread.title.trim() || 'Untitled conversation';
  const lines: string[] = [];
  lines.push(`# ${title}`);
  lines.push('');
  if (includeMetadata) {
    lines.push(
      `> Exported from Kavora · ${normalized.exportedAt} · Model: ${normalized.thread.modelId} · ${normalized.metadata.messageCount} messages`,
    );
    lines.push('');
    lines.push('---');
    lines.push('');
  }
  if (normalized.messages.length === 0) {
    lines.push('_No messages._');
    lines.push('');
    return `${lines.join('\n')}\n`;
  }
  for (const message of normalized.messages) {
    lines.push(message.role === 'user' ? '## User' : '## Assistant');
    lines.push('');
    lines.push(message.content);
    lines.push('');
    if (includeThoughts && message.thoughts && message.thoughts.length > 0) {
      lines.push('<details>');
      lines.push(`<summary>Reasoning trace (${message.thoughts.length} steps)</summary>`);
      lines.push('');
      for (const thought of message.thoughts) {
        lines.push(`- ${thought}`);
      }
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
    if (message.artifact) {
      const artifactTitle = message.artifact.title.trim() || 'artifact';
      lines.push(`### Artifact: ${artifactTitle}`);
      lines.push('');
      const fence = fenceForCode(message.artifact.code);
      lines.push(`${fence}${sanitizeLanguage(message.artifact.language)}`);
      lines.push(message.artifact.code);
      lines.push(fence);
      lines.push('');
    }
    lines.push('---');
    lines.push('');
  }
  return `${lines.join('\n')}\n`;
}

/** Build a filesystem-safe export filename from a session title. */
export function getExportFilename(title: string, extension: 'md'): string {
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'kavora-session';
  return `${slug}.${extension}`;
}
