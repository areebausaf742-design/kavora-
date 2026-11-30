/**
 * Data actions for the settings area: Markdown export and delete-all-chats.
 * Both operate on the real workspace store (localStorage snapshot) and the
 * real backend (/api/threads), never on mock data.
 */

import { buildMarkdownExport, downloadTextFile } from '@/lib/session-io';
import { parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';

function readSnapshot() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseWorkspace(raw) : null;
  } catch {
    return null;
  }
}

/** Export the active chat (or the most recent one) as a Markdown file. */
export function exportActiveChatMarkdown(): boolean {
  try {
    const snapshot = readSnapshot();
    if (!snapshot) return false;
    const thread =
      snapshot.threads.find((candidate) => candidate.id === snapshot.activeId) ??
      snapshot.threads[0];
    if (!thread) return false;
    const built = buildMarkdownExport({
      thread,
      messages: snapshot.conversations[thread.id] ?? [],
    });
    downloadTextFile(built.filename, built.content, built.mimeType);
    return true;
  } catch {
    return false;
  }
}

/** Remove the server copy first; keep local data intact if the request fails. */
export async function deleteAllChats(): Promise<{ deleted: number; failed: number }> {
  try {
    const response = await fetch('/api/threads', { method: 'DELETE' });
    if (!response.ok) return { deleted: 0, failed: 1 };
    const result = await response.json() as { deleted?: number };
    const snapshot = readSnapshot();
    if (snapshot) {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...snapshot, threads: [], conversations: {}, activeId: null }));
      const linksKey = 'kavora.workspace.api-sync.v1';
      const links = JSON.parse(localStorage.getItem(linksKey) ?? '{}');
      localStorage.setItem(linksKey, JSON.stringify({ ...links, threads: {} }));
      window.dispatchEvent(new Event('kavora:chats-deleted'));
    }
    return { deleted: result.deleted ?? 0, failed: 0 };
  } catch {
    return { deleted: 0, failed: 1 };
  }
}
