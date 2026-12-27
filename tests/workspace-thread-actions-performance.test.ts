import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { copyShareLink, downloadThreadMarkdown } from '@/lib/share-actions';
import { toast } from 'sonner';
import { useWorkspaceThreadActions } from '@/hooks/use-workspace-thread-actions';
import type { Message, Thread } from '@/types/workspace';

vi.mock('@/lib/share-actions', () => ({
  copyShareLink: vi.fn(),
  downloadThreadMarkdown: vi.fn(),
}));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() },
}));

const thread = {
  id: 'thread-1',
  title: 'Existing conversation',
  modelId: 'kavora',
  updatedAt: '2026-12-27T00:00:00.000Z',
} as Thread;

function assistantMessage(content: string): Message {
  return {
    id: 'answer-1',
    role: 'assistant',
    content,
    status: 'complete',
  } as Message;
}

describe('stable workspace thread actions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('keeps callback identities stable and uses the newest messages after stream updates', async () => {
    const initialMessages = [assistantMessage('Before streaming')];
    const latestMessages = [assistantMessage('Latest streamed answer')];
    vi.mocked(copyShareLink).mockResolvedValue({ status: 'copied' });

    const { result, rerender } = renderHook(
      ({ conversations }: { conversations: Record<string, Message[]> }) =>
        useWorkspaceThreadActions(conversations),
      { initialProps: { conversations: { 'thread-1': initialMessages } } },
    );
    const shareBefore = result.current.shareThread;
    const exportBefore = result.current.exportThread;

    rerender({ conversations: { 'thread-1': latestMessages } });

    expect(result.current.shareThread).toBe(shareBefore);
    expect(result.current.exportThread).toBe(exportBefore);

    await act(async () => {
      await result.current.shareThread(thread);
    });
    expect(copyShareLink).toHaveBeenCalledWith(thread, latestMessages);
    expect(toast.success).toHaveBeenCalledWith('Share link copied');

    act(() => {
      result.current.exportThread(thread);
    });
    expect(downloadThreadMarkdown).toHaveBeenCalledWith(thread, latestMessages);
    expect(toast.success).toHaveBeenCalledWith('Markdown file downloaded');
  });
});
