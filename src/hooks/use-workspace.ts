'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createDemoReply, initialConversations, initialThreads } from '@/lib/mock-threads';
import { parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';
import type { Message, WorkspaceSnapshot } from '@/types/workspace';

const initialState = (): WorkspaceSnapshot => ({
  version: 1,
  threads: initialThreads,
  conversations: initialConversations,
  activeId: '1',
  modelId: 'pro',
});
export function useWorkspace() {
  const [state, setState] = useState<WorkspaceSnapshot>(initialState);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const job = useRef<{ threadId: string; messageId: string } | null>(null);
  useEffect(() => {
    let disposed = false;
    // Hydrate after mount so server and first client render remain identical.
    queueMicrotask(() => {
      if (disposed) return;
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = parseWorkspace(saved);
          if (parsed) setState(parsed);
          else setStorageError(true);
        }
      } catch {
        setStorageError(true);
      }
      setReady(true);
    });
    return () => {
      disposed = true;
      if (timer.current) clearInterval(timer.current);
    };
  }, []);
  useEffect(() => {
    if (!ready) return;
    const persist = () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        setStorageError(true);
      }
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') persist();
    };
    const save = setTimeout(persist, 250);
    window.addEventListener('pagehide', persist);
    document.addEventListener('visibilitychange', onHidden);
    return () => {
      clearTimeout(save);
      window.removeEventListener('pagehide', persist);
      document.removeEventListener('visibilitychange', onHidden);
    };
  }, [state, ready]);
  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    const current = job.current;
    if (current)
      setState((s) => ({
        ...s,
        conversations: {
          ...s.conversations,
          [current.threadId]: (s.conversations[current.threadId] ?? []).map((m) =>
            m.id === current.messageId ? { ...m, status: 'stopped' } : m,
          ),
        },
      }));
    job.current = null;
    setStreaming(false);
  }, []);
  const streamReply = (threadId: string, prompt: string, extended: boolean, base: Message[]) => {
    const reply = { ...createDemoReply(prompt, extended), id: crypto.randomUUID() };
    const tokens = reply.content.match(/\S+\s*/g) ?? [];
    let position = 0;
    job.current = { threadId, messageId: reply.id };
    setStreaming(true);
    setState((s) => ({
      ...s,
      conversations: {
        ...s.conversations,
        [threadId]: [...base, { ...reply, content: '', artifact: undefined }],
      },
    }));
    timer.current = setInterval(() => {
      position += 1;
      const complete = position >= tokens.length;
      setState((s) => ({
        ...s,
        conversations: {
          ...s.conversations,
          [threadId]: (s.conversations[threadId] ?? []).map((m) =>
            m.id === reply.id
              ? {
                  ...reply,
                  content: tokens.slice(0, position).join(''),
                  artifact: complete ? reply.artifact : undefined,
                  status: complete ? 'complete' : 'streaming',
                }
              : m,
          ),
        },
      }));
      if (complete) {
        if (timer.current) clearInterval(timer.current);
        timer.current = null;
        job.current = null;
        setStreaming(false);
      }
    }, 24);
  };
  const send = (content: string, extended: boolean) => {
    if (!content.trim() || job.current || content.length > 20000) return false;
    const threadId = state.activeId ?? crypto.randomUUID();
    const base = [
      ...(state.conversations[threadId] ?? []),
      { id: crypto.randomUUID(), role: 'user' as const, content: content.trim() },
    ];
    setState((s) => ({
      ...s,
      activeId: threadId,
      threads: s.threads.some((t) => t.id === threadId)
        ? s.threads.map((t) =>
            t.id === threadId
              ? {
                  ...t,
                  updatedAt: new Date().toISOString(),
                  title: t.title === 'Untitled thread' ? content.trim().slice(0, 48) : t.title,
                }
              : t,
          )
        : [
            {
              id: threadId,
              title: content.trim().slice(0, 48),
              group: 'Today',
              updatedAt: new Date().toISOString(),
              modelId: s.modelId,
            },
            ...s.threads,
          ],
    }));
    streamReply(threadId, content, extended, base);
    return true;
  };
  const revise = (messageId: string, content?: string) => {
    if (!state.activeId || job.current) return;
    const messages = state.conversations[state.activeId] ?? [];
    const index = messages.findIndex((m) => m.id === messageId);
    const userIndex = messages[index]?.role === 'user' ? index : index - 1;
    if (userIndex < 0 || messages[userIndex]?.role !== 'user') return;
    const base = messages.slice(0, userIndex + 1);
    if (content !== undefined) base[userIndex] = { ...base[userIndex], content };
    streamReply(state.activeId, base[userIndex].content, true, base);
  };
  const branch = (messageId: string) => {
    if (!state.activeId) return;
    const messages = state.conversations[state.activeId] ?? [];
    const index = messages.findIndex((m) => m.id === messageId);
    if (index < 0) return;
    const id = crypto.randomUUID();
    setState((s) => ({
      ...s,
      activeId: id,
      threads: [
        {
          id,
          title: `Branch · ${s.threads.find((t) => t.id === s.activeId)?.title ?? 'Conversation'}`,
          group: 'Today',
          modelId: s.modelId,
          updatedAt: new Date().toISOString(),
        },
        ...s.threads,
      ],
      conversations: {
        ...s.conversations,
        [id]: messages
          .slice(0, index + 1)
          .map((m) => ({ ...m, status: m.status === 'streaming' ? 'stopped' : m.status })),
      },
    }));
  };
  const newThread = useCallback(() => {
    const id = crypto.randomUUID();
    setState((s) => ({
      ...s,
      activeId: id,
      threads: [
        {
          id,
          title: 'Untitled thread',
          group: 'Today',
          modelId: s.modelId,
          updatedAt: new Date().toISOString(),
        },
        ...s.threads,
      ],
      conversations: { ...s.conversations, [id]: [] },
    }));
  }, []);
  const reset = () => {
    stop();
    setState(initialState());
    setStorageError(false);
  };
  return {
    state,
    setState,
    ready,
    storageError,
    streaming,
    send,
    stop,
    revise,
    branch,
    newThread,
    reset,
  };
}
