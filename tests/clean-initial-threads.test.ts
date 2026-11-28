import { describe, expect, it } from 'vitest';
import { initialConversations, initialThreads } from '@/lib/mock-threads';
import {
  DEFAULT_SETTINGS,
  DEMO_THREAD_IDS,
  FRESH_THREAD_ID,
  isBrowserRuntime,
  isDemoThread,
  purgeDemoThreadsFromStorage,
  STORAGE_KEY,
  stripDemoThreadsForBrowser,
} from '@/lib/workspace-storage';
import type { Message, Thread, WorkspaceSnapshot } from '@/types/workspace';

const seeded = (): WorkspaceSnapshot => ({
  version: 1,
  threads: initialThreads,
  conversations: initialConversations,
  activeId: '1',
  modelId: 'pro',
  settings: { ...DEFAULT_SETTINGS },
});

const userThread = (id: string, title: string): Thread => ({
  id,
  title,
  group: 'Today',
  modelId: 'kavora',
  updatedAt: '2026-11-28T09:00:00Z',
});

describe('stripDemoThreadsForBrowser', () => {
  it('removes every unedited demo thread and leaves one clean empty New thread', () => {
    const result = stripDemoThreadsForBrowser(seeded());

    expect(result.threads).toEqual([
      expect.objectContaining({ id: FRESH_THREAD_ID, title: 'New thread', group: 'Today' }),
    ]);
    expect(result.conversations).toEqual({ [FRESH_THREAD_ID]: [] });
    expect(result.activeId).toBe(FRESH_THREAD_ID);
    expect(result.threads.map((t) => t.title)).not.toContain('Product launch roadmap');
    expect(result.threads.map((t) => t.title)).not.toContain('Writing that sounds like me');
  });

  it('keeps real user threads and drops only the demo fillers', () => {
    const mine = userThread('user-thread-1', 'My product plan');
    const snapshot: WorkspaceSnapshot = {
      ...seeded(),
      threads: [...initialThreads, mine],
      conversations: { ...initialConversations, [mine.id]: [] },
      activeId: mine.id,
    };
    const result = stripDemoThreadsForBrowser(snapshot);

    expect(result.threads).toEqual([mine]);
    expect(result.activeId).toBe(mine.id);
    expect(result.conversations[mine.id]).toEqual([]);
  });

  it('keeps a demo-titled thread once the user has messaged in it', () => {
    const edited: Message[] = [{ id: 'mine', role: 'user', content: 'My own question' }];
    const snapshot: WorkspaceSnapshot = {
      ...seeded(),
      threads: [initialThreads[0]!],
      conversations: { [initialThreads[0]!.id]: edited },
      activeId: initialThreads[0]!.id,
    };
    const result = stripDemoThreadsForBrowser(snapshot);

    expect(result.threads).toEqual([initialThreads[0]]);
    expect(result.conversations[initialThreads[0]!.id]).toEqual(edited);
  });
});

describe('isDemoThread', () => {
  it('matches every blacklisted demo id', () => {
    for (const id of DEMO_THREAD_IDS) {
      expect(isDemoThread({ id, title: 'A perfectly ordinary title' })).toBe(true);
    }
    for (const id of ['1', '2', '3', '4', '5', '6']) {
      expect(isDemoThread({ id, title: 'A perfectly ordinary title' })).toBe(true);
    }
  });

  it('matches every blacklisted demo title case-insensitively and trimmed', () => {
    const titles = [
      'Product launch roadmap',
      'Writing that sounds like me',
      'Write a typed roadmap for a small team',
      'Plan a calmer workweek',
      'Production API architecture review',
    ];
    for (const title of titles) {
      expect(isDemoThread({ id: 'user-owned-thread', title: `  ${title.toUpperCase()} ` })).toBe(
        true,
      );
    }
  });

  it('never flags a genuine user thread', () => {
    expect(isDemoThread(userThread('user-thread-2', 'My own notes'))).toBe(false);
  });
});

describe('purgeDemoThreadsFromStorage', () => {
  const persist = (snapshot: WorkspaceSnapshot) =>
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot));

  it('drops demo threads from an already-persisted browser snapshot', () => {
    const mine = userThread('user-thread-3', 'Kept thread');
    persist({
      ...seeded(),
      threads: [...initialThreads, mine],
      conversations: { ...initialConversations, [mine.id]: [] },
      activeId: '1',
    });

    const cleaned = purgeDemoThreadsFromStorage(localStorage);

    expect(cleaned?.threads).toEqual([mine]);
    expect(cleaned?.activeId).toBe(mine.id);
    expect(cleaned?.conversations[initialThreads[0]!.id]).toBeUndefined();
  });

  it('returns null when nothing is persisted or the snapshot is unreadable', () => {
    localStorage.removeItem(STORAGE_KEY);
    expect(purgeDemoThreadsFromStorage(localStorage)).toBeNull();
    localStorage.setItem(STORAGE_KEY, '{broken');
    expect(purgeDemoThreadsFromStorage(localStorage)).toBeNull();
  });

  it('detects the Vitest runtime so fixtures are never rewritten under test', () => {
    expect(isBrowserRuntime()).toBe(false);
  });
});
