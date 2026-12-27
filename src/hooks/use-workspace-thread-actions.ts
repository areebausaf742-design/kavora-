'use client';

import { useCallback, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { copyShareLink, downloadThreadMarkdown } from '@/lib/share-actions';
import type { Message, Thread } from '@/types/workspace';

const EMPTY_MESSAGES: Message[] = [];

/**
 * Keep sidebar thread actions stable while the conversation snapshot changes.
 * Stream deltas replace the conversations map; reading it through this ref
 * avoids invalidating memoized navigation UI on every streamed frame.
 */
export function useWorkspaceThreadActions(
  conversations: Readonly<Record<string, Message[]>>,
) {
  const latestConversations = useRef(conversations);

  useEffect(() => {
    latestConversations.current = conversations;
  }, [conversations]);

  const shareThread = useCallback(async (thread: Thread) => {
    const result = await copyShareLink(
      thread,
      latestConversations.current[thread.id] ?? EMPTY_MESSAGES,
    );
    if (result.status === 'copied') toast.success('Share link copied');
    else if (result.status === 'too-large') {
      toast.error(
        'This conversation is too large for a share link. Export it as Markdown instead.',
      );
    } else {
      toast.error('Could not copy the share link');
    }
  }, []);

  const exportThread = useCallback((thread: Thread) => {
    downloadThreadMarkdown(thread, latestConversations.current[thread.id] ?? EMPTY_MESSAGES);
    toast.success('Markdown file downloaded');
  }, []);

  return { shareThread, exportThread };
}
