import type {
  Artifact,
  Message,
  Thread,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '@/types/workspace';
export const STORAGE_KEY = 'kavora.workspace.v1';

/** Upper bound for custom system instructions kept in local storage. */
export const MAX_SYSTEM_INSTRUCTIONS = 8000;

export const DEFAULT_SETTINGS: WorkspaceSettings = {
  systemInstructions: '',
  defaultExtendedThinking: true,
};

/**
 * A quiet, empty starting workspace: no seeded demo threads, no marketing copy.
 * Kept compatible with `parseWorkspace` so it can be persisted and reloaded.
 */
export function createDefaultSnapshot(): WorkspaceSnapshot {
  return {
    version: 1,
    threads: [],
    conversations: {},
    activeId: null,
    modelId: 'kavora',
    settings: { ...DEFAULT_SETTINGS },
  };
}

const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 100000;

/**
 * Validate persisted settings. Missing settings fall back to defaults so
 * older snapshots keep loading; malformed settings fail the whole parse
 * (consistent with the strict snapshot validator).
 */
function isSettings(value: unknown): value is WorkspaceSettings {
  if (value === undefined) return true;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const settings = value as Partial<WorkspaceSettings>;
  return (
    typeof settings.systemInstructions === 'string' &&
    settings.systemInstructions.length <= MAX_SYSTEM_INSTRUCTIONS &&
    typeof settings.defaultExtendedThinking === 'boolean'
  );
}
function isArtifact(value: unknown): value is Artifact {
  if (!value || typeof value !== 'object') return false;
  const a = value as Artifact;
  return [a.id, a.title, a.language, a.code].every(text);
}
function isMessage(value: unknown): value is Message {
  if (!value || typeof value !== 'object') return false;
  const m = value as Message;
  return (
    text(m.id) &&
    text(m.content) &&
    ['user', 'assistant'].includes(m.role) &&
    (!m.artifact || isArtifact(m.artifact)) &&
    (!m.thoughts || (Array.isArray(m.thoughts) && m.thoughts.every(text)))
  );
}
export function parseWorkspace(raw: string): WorkspaceSnapshot | null {
  try {
    const value = JSON.parse(raw) as WorkspaceSnapshot;
    if (
      value.version !== 1 ||
      !Array.isArray(value.threads) ||
      value.threads.length > 100 ||
      !value.conversations ||
      typeof value.conversations !== 'object'
    )
      return null;
    if (
      !value.threads.every(
        (t: Thread) =>
          t &&
          [t.id, t.title, t.updatedAt, t.modelId].every(text) &&
          ['Pinned', 'Today', 'Previous 7 Days'].includes(t.group),
      )
    )
      return null;
    if (
      !['kavora', 'pro', 'light'].includes(value.modelId) ||
      !(value.activeId === null || value.threads.some((t) => t.id === value.activeId))
    )
      return null;
    if (!isSettings(value.settings)) return null;
    const settings: WorkspaceSettings = value.settings
      ? { ...value.settings }
      : { ...DEFAULT_SETTINGS };
    const conversations: Record<string, Message[]> = {};
    for (const thread of value.threads) {
      const messages = value.conversations[thread.id] ?? [];
      if (!Array.isArray(messages) || messages.length > 500 || !messages.every(isMessage))
        return null;
      conversations[thread.id] = messages.map((m) => ({
        ...m,
        status: m.status === 'streaming' ? 'stopped' : m.status,
      }));
    }
    return { ...value, settings, conversations };
  } catch {
    return null;
  }
}
