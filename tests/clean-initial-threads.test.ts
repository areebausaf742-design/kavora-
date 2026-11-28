import { describe, expect, it } from 'vitest';
import { initialConversations, initialThreads } from '@/lib/mock-threads';
import {
  DEFAULT_SETTINGS,
  FRESH_THREAD_ID,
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
