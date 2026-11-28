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

const ALLOWED_GROUPS = ['Pinned', 'Today', 'Previous 7 Days'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBoundedString(value: unknown, maxLength: number = MAX_EXPORT_CONTENT_LENGTH): value is string {
  return typeof value === 'string' && value.length <= maxLength;
}

function isNonEmptyBoundedString(value: unknown, maxLength: number = 1000): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength;
}

function isParseableDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    !Number.isNaN(Date.parse(value))
  );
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

/** Serialize a session to pretty-printed JSON. */
export function exportSessionToJson(session: ExportedSession | SessionInput): string {
  const normalized = normalizeSession(session);
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

/**
 * Validate an unknown value against the exported-session schema.
 * Returns every violation found (empty `errors` means valid).
 */
export function validateExportedSession(data: unknown): SessionValidationResult {
  const errors: string[] = [];
  if (!isRecord(data)) {
    return { valid: false, errors: ['Session must be an object.'] };
  }
  if (data.version !== SESSION_EXPORT_VERSION) {
    errors.push(`Unsupported version: expected ${SESSION_EXPORT_VERSION}.`);
  }
  if (!isParseableDate(data.exportedAt)) {
    errors.push('exportedAt must be a valid ISO date string.');
  }
  if (!isRecord(data.thread)) {
    errors.push('thread must be an object.');
  } else {
    if (!isNonEmptyBoundedString(data.thread.id)) {
      errors.push('thread.id must be a non-empty string.');
    }
    if (!isBoundedString(data.thread.title, 1000)) {
      errors.push('thread.title must be a string.');
    }
    if (!isNonEmptyBoundedString(data.thread.modelId)) {
      errors.push('thread.modelId must be a non-empty string.');
    }
    if (!isParseableDate(data.thread.updatedAt)) {
      errors.push('thread.updatedAt must be a valid ISO date string.');
    }
    if (
      data.thread.group !== undefined &&
      !(typeof data.thread.group === 'string' && ALLOWED_GROUPS.includes(data.thread.group as (typeof ALLOWED_GROUPS)[number]))
    ) {
      errors.push('thread.group must be one of: Pinned, Today, Previous 7 Days.');
    }
  }
  if (!Array.isArray(data.messages)) {
    errors.push('messages must be an array.');
  } else {
    if (data.messages.length > MAX_EXPORT_MESSAGES) {
      errors.push(`messages exceeds the ${MAX_EXPORT_MESSAGES}-message limit.`);
    }
    data.messages.forEach((raw, index) => {
      const prefix = `messages[${index}]`;
      if (!isRecord(raw)) {
        errors.push(`${prefix} must be an object.`);
        return;
      }
      if (!isNonEmptyBoundedString(raw.id)) {
        errors.push(`${prefix}.id must be a non-empty string.`);
      }
      if (raw.role !== 'user' && raw.role !== 'assistant') {
        errors.push(`${prefix}.role must be "user" or "assistant".`);
      }
      if (!isBoundedString(raw.content)) {
        errors.push(`${prefix}.content must be a string within the length limit.`);
      }
      if (raw.thoughts !== undefined) {
        if (!Array.isArray(raw.thoughts) || raw.thoughts.length > 100 || !raw.thoughts.every((t) => isBoundedString(t))) {
          errors.push(`${prefix}.thoughts must be an array of strings.`);
        }
      }
      if (raw.artifact !== undefined) {
        if (!isRecord(raw.artifact)) {
          errors.push(`${prefix}.artifact must be an object.`);
        } else {
          for (const field of ['id', 'title', 'language', 'code'] as const) {
            if (!isBoundedString(raw.artifact[field])) {
              errors.push(`${prefix}.artifact.${field} must be a string within the length limit.`);
            }
          }
        }
      }
      if (raw.status !== undefined && raw.status !== 'complete' && raw.status !== 'stopped' && raw.status !== 'streaming') {
        errors.push(`${prefix}.status must be "complete", "stopped", or "streaming".`);
      }
      if (raw.createdAt !== undefined && !isParseableDate(raw.createdAt)) {
        errors.push(`${prefix}.createdAt must be a valid ISO date string.`);
      }
    });
  }
  if (!isRecord(data.metadata)) {
    errors.push('metadata must be an object.');
  } else {
    const metadataFields = ['messageCount', 'userCount', 'assistantCount', 'artifactCount'] as const;
    for (const field of metadataFields) {
      if (
        typeof data.metadata[field] !== 'number' ||
        !Number.isInteger(data.metadata[field]) ||
        (data.metadata[field] as number) < 0
      ) {
        errors.push(`metadata.${field} must be a non-negative integer.`);
      }
    }
    if (Array.isArray(data.messages)) {
      const expected = {
        messageCount: data.messages.length,
        userCount: data.messages.filter((message) => isRecord(message) && message.role === 'user').length,
        assistantCount: data.messages.filter((message) => isRecord(message) && message.role === 'assistant').length,
        artifactCount: data.messages.filter((message) => isRecord(message) && isRecord(message.artifact)).length,
      };
      for (const field of metadataFields) {
        if (data.metadata[field] !== undefined && data.metadata[field] !== expected[field]) {
          errors.push(`metadata.${field} does not match messages.`);
        }
      }
    }
  }
  return { valid: errors.length === 0, errors };
}

/** Type guard for ExportedSession. */
export function isExportedSession(data: unknown): data is ExportedSession {
  return validateExportedSession(data).valid;
}

/**
 * Parse and validate a JSON backup string.
 * Returns the normalized session, or null when the payload is invalid
 * JSON or fails schema validation. Streaming statuses are normalized
 * to "stopped" so restored sessions never resume mid-stream.
 */
export function parseSessionJson(json: string): ExportedSession | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return null;
  }
  if (!validateExportedSession(parsed).valid) return null;
  const session = parsed as ExportedSession;
  const messages = session.messages.map(toExportedMessage);
  return {
    version: SESSION_EXPORT_VERSION,
    exportedAt: session.exportedAt,
    thread: copyExportedThread(session.thread),
    messages,
    metadata: countMetadata(messages),
  };
}

/** Build a filesystem-safe export filename from a session title. */
export function getExportFilename(title: string, extension: 'md' | 'json'): string {
  const slug =
    title
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'kavora-session';
  return `${slug}.${extension}`;
}
