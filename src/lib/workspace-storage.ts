import type { Artifact, Message, Thread, WorkspaceSnapshot } from '@/types/workspace';
export const STORAGE_KEY = 'kavora.workspace.v1';
const text = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= 100000;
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
    return { ...value, conversations };
  } catch {
    return null;
  }
}
