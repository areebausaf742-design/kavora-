'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadMemories, type MemoryItem } from '@/features/memory/memory-store';
import {
  activeProviderConfig,
  activeProviderHeaders,
  defaultState as defaultProviderState,
  PROVIDER_STORAGE_KEY,
  readProviderState,
  saveProviderState,
  setCleanMode,
  toProviderTier,
  WORKSPACE_SYNC_EVENT,
  type ProviderState,
} from '@/features/providers/provider-store';
import { createDemoReply, initialConversations, initialThreads } from '@/lib/mock-threads';
import { sanitizeSearchState } from '@/lib/web-search-client';
import { estimateMessagesTokens, estimateTokens } from '@/lib/token-estimator';
import {
  DEFAULT_SETTINGS,
  isBrowserRuntime,
  isDemoThread,
  parseWorkspace,
  purgeDemoThreadsFromStorage,
  STORAGE_KEY,
  stripDemoThreadsForBrowser,
} from '@/lib/workspace-storage';
import type { ChatMessage, ChatStreamEvent } from '@/lib/ai/types';
import {
  WEB_SEARCH_ERROR_MESSAGES,
  type SearchState,
  type WebSearchErrorCode,
} from '@/types/web-search';
import type {
  Artifact,
  Message,
  StreamTelemetry,
  WorkspaceSettings,
  WorkspaceSnapshot,
} from '@/types/workspace';

/**
 * Which transport carries a generation:
 * - 'auto': use the live /api/chat SSE stream, falling back to local
 *   synthesis when fetch is unavailable, the browser is offline, or the
 *   code runs in a unit-test environment without a running server.
 * - 'sse': always attempt the live stream (still falls back on failure).
 * - 'local': always use the local streaming synthesizer.
 */
export type StreamTransport = 'auto' | 'sse' | 'local';

export interface UseWorkspaceOptions {
  transport?: StreamTransport;
  /** Called when a live stream emits a generated artifact (opens the Workbench). */
  onArtifact?: (artifact: Artifact) => void;
}

interface StartGenerationArgs {
  threadId: string;
  prompt: string;
  extended: boolean;
  base: Message[];
  modelId: string;
  systemInstructions: string;
  /** Answer from live web-search evidence. Search turns always use the server stream. */
  webSearch?: boolean;
}

/** A search request the server refused before streaming began. */
class SearchRequestFailed extends Error {
  constructor(readonly code: WebSearchErrorCode) {
    super(WEB_SEARCH_ERROR_MESSAGES[code]);
  }
}

async function searchRequestFailureCode(response: Response): Promise<WebSearchErrorCode> {
  if (response.status === 429) return 'rate_limited';
  const body: unknown = await response.json().catch(() => null);
  const code =
    body &&
    typeof body === 'object' &&
    'error' in body &&
    body.error &&
    typeof body.error === 'object'
      ? (body.error as { code?: unknown }).code
      : undefined;
  if (code === 'RATE_LIMITED') return 'rate_limited';
  if (code === 'VALIDATION_ERROR') return 'invalid_query';
  return 'network_error';
}

const MAX_SYSTEM_INSTRUCTIONS_PAYLOAD = 32_000;

const seededState = (): WorkspaceSnapshot => ({
  version: 1,
  threads: initialThreads,
  conversations: initialConversations,
  activeId: '1',
  modelId: 'pro',
  settings: { ...DEFAULT_SETTINGS },
});

const emptyState = (): WorkspaceSnapshot => ({
  version: 1,
  threads: [],
  conversations: {},
  activeId: null,
  modelId: 'pro',
  settings: { ...DEFAULT_SETTINGS },
});

/** Browser sessions never seed demo threads; tests keep the seeded fixtures. */
const initialState = (): WorkspaceSnapshot =>
  isBrowserRuntime() ? stripDemoThreadsForBrowser(emptyState()) : seededState();

function stripDemoThreads(snapshot: WorkspaceSnapshot): WorkspaceSnapshot {
  const threads = snapshot.threads.filter((thread) => !isDemoThread(thread));
  const conversations = Object.fromEntries(
    threads.map(({ id }) => [id, snapshot.conversations[id] ?? []]),
  );
  const activeId = threads.some(({ id }) => id === snapshot.activeId)
    ? snapshot.activeId
    : (threads[0]?.id ?? null);
  return { ...snapshot, threads, conversations, activeId };
}

function safeReadProviderState(): ProviderState {
  try {
    if (typeof localStorage === 'undefined') return defaultProviderState;
    return readProviderState(localStorage);
  } catch {
    return defaultProviderState;
  }
}

function readPinnedMemories(): MemoryItem[] {
  try {
    return loadMemories().filter((item) => item.pinned && item.content.trim().length > 0);
  } catch {
    return [];
  }
}

export function buildSystemInstructionsWithMemory(baseInstructions: string): string {
  const sections: string[] = [];
  const trimmedBase = baseInstructions.trim();
  if (trimmedBase) sections.push(trimmedBase);
  const pinned = readPinnedMemories();
  if (pinned.length > 0) {
    const memoryEntries = pinned
      .map((item) => `[Pinned Memory · ${item.category}] ${item.title}\n${item.content.trim()}`)
      .join('\n\n');
    sections.push(`Pinned Knowledge Vault:\n${memoryEntries}`);
  }
  const combined = sections.join('\n\n');
  return combined.length > MAX_SYSTEM_INSTRUCTIONS_PAYLOAD
    ? combined.slice(0, MAX_SYSTEM_INSTRUCTIONS_PAYLOAD)
    : combined;
}

/** True when the runtime looks like a unit test (vitest/jest) environment. */
function isUnitTestEnvironment(): boolean {
  try {
    if (typeof process === 'undefined' || !process.env) return false;
    return process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
  } catch {
    return false;
  }
}

/** Decide, synchronously, whether to attempt the live SSE transport. */
function shouldUseSse(transport: StreamTransport): boolean {
  if (transport === 'local') return false;
  if (typeof fetch !== 'function') return false;
  if (transport === 'sse') return true;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  if (isUnitTestEnvironment()) return false;
  return true;
}

/**
 * Consume a `text/event-stream` body, dispatching each `data:` frame as a
 * parsed ChatStreamEvent. Frames are split on blank lines per the SSE spec.
 */
async function readSseStream(
  response: Response,
  signal: AbortSignal,
  onEvent: (event: ChatStreamEvent) => void,
): Promise<void> {
  if (!response.body) throw new Error('The chat stream has no body.');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchFrame = (frame: string) => {
    const data: string[] = [];
    for (const line of frame.split('\n')) {
      if (!line || line.startsWith(':')) continue;
      const separator = line.indexOf(':');
      const field = separator < 0 ? line : line.slice(0, separator);
      const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');
      if (field === 'data') data.push(value);
    }
    if (data.length === 0) return;
    try {
      onEvent(JSON.parse(data.join('\n')) as ChatStreamEvent);
    } catch {
      // Ignore malformed frames and keep consuming the stream.
    }
  };

  const pump = (flush: boolean) => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let separator = buffer.indexOf('\n\n');
    while (separator >= 0) {
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      if (frame.trim()) dispatchFrame(frame);
      separator = buffer.indexOf('\n\n');
    }
    if (flush && buffer.trim()) {
      dispatchFrame(buffer);
      buffer = '';
    }
  };

  try {
    while (true) {
      if (signal.aborted) throw new Error('The chat stream was aborted.');
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      pump(false);
    }
    buffer += decoder.decode();
    pump(true);
  } finally {
    reader.releaseLock();
  }
}

export function useWorkspace(options: UseWorkspaceOptions = {}) {
  const transport: StreamTransport = options.transport ?? 'auto';
  const [state, setState] = useState<WorkspaceSnapshot>(initialState);
  const [providerState, setProviderState] = useState<ProviderState>(defaultProviderState);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [telemetry, setTelemetry] = useState<StreamTelemetry | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const job = useRef<{ threadId: string; messageId: string } | null>(null);
  const onArtifactRef = useRef(options.onArtifact);

  const activeProvider = providerState.activeProvider;
  const cleanMode = providerState.cleanMode;
  const isLiveMode = Boolean(activeProvider) || telemetry?.mode === 'live';
  const modeLabel: 'LIVE AI' | 'Kavora AI' = isLiveMode ? 'LIVE AI' : 'Kavora AI';

  useEffect(() => {
    onArtifactRef.current = options.onArtifact;
  });

  useEffect(() => {
    let disposed = false;

    const hydrateFromStorage = () => {
      if (disposed) return;
      const latestProvider = safeReadProviderState();
      setProviderState(latestProvider);
      try {
        const saved = localStorage.getItem(STORAGE_KEY);
        if (saved) {
          const parsed = parseWorkspace(saved);
          if (parsed) {
            const base = latestProvider.cleanMode ? stripDemoThreads(parsed) : parsed;
            if (isBrowserRuntime()) {
              // Rewrites localStorage whenever a stale demo seed is found, so
              // pre-made chats cannot survive a reload in a real browser.
              const cleaned = purgeDemoThreadsFromStorage(localStorage);
              setState(stripDemoThreadsForBrowser(cleaned ?? base));
            } else {
              setState(base);
            }
          } else {
            setStorageError(true);
          }
        } else if (latestProvider.cleanMode) {
          setState(emptyState());
        } else if (isBrowserRuntime()) {
          setState(stripDemoThreadsForBrowser(emptyState()));
        }
      } catch {
        setStorageError(true);
      }
    };

    // Hydrate after mount so server and first client render remain identical.
    queueMicrotask(() => {
      if (disposed) return;
      hydrateFromStorage();
      setReady(true);
    });

    const onStorage = (event: StorageEvent) => {
      if (event.key === PROVIDER_STORAGE_KEY || event.key === STORAGE_KEY || event.key === null) {
        hydrateFromStorage();
      }
    };

    const onWorkspaceSync = (event: Event) => {
      event.preventDefault();
      hydrateFromStorage();
    };

    window.addEventListener('storage', onStorage);
    window.addEventListener(WORKSPACE_SYNC_EVENT, onWorkspaceSync);
    return () => {
      disposed = true;
      window.removeEventListener('storage', onStorage);
      window.removeEventListener(WORKSPACE_SYNC_EVENT, onWorkspaceSync);
      if (timer.current) clearInterval(timer.current);
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const labels = document.querySelectorAll('.demo-label');
    for (const node of labels) {
      if (node.textContent !== modeLabel) {
        node.textContent = modeLabel;
      }
    }
  }, [modeLabel, state.activeId, state.conversations, telemetry]);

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

  const clearJob = () => {
    job.current = null;
    setStreaming(false);
  };

  const patchMessage = (
    threadId: string,
    messageId: string,
    patch: (message: Message) => Message,
  ) => {
    setState((s) => ({
      ...s,
      conversations: {
        ...s.conversations,
        [threadId]: (s.conversations[threadId] ?? []).map((m) =>
          m.id === messageId ? patch(m) : m,
        ),
      },
    }));
  };

  const stop = useCallback(() => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
    const activeAbort = abortRef.current;
    abortRef.current = null;
    activeAbort?.abort();
    const current = job.current;
    if (current)
      setState((s) => ({
        ...s,
        conversations: {
          ...s.conversations,
          [current.threadId]: (s.conversations[current.threadId] ?? []).map((m) => {
            if (m.id !== current.messageId) return m;
            // A search cut short by the user is an interruption, not an endless status line.
            const searchPending =
              m.search?.status === 'searching' || m.search?.status === 'synthesizing';
            return {
              ...m,
              status: 'stopped' as const,
              ...(searchPending && m.search
                ? {
                    search: {
                      status: 'error' as const,
                      ...(m.search.sources ? { sources: m.search.sources } : {}),
                      error: {
                        code: 'interrupted' as const,
                        message: WEB_SEARCH_ERROR_MESSAGES.interrupted,
                      },
                    },
                  }
                : {}),
            };
          }),
        },
      }));
    job.current = null;
    setStreaming(false);
  }, []);

  /** Local streaming synthesis — the offline / test / no-fetch fallback. */
  const runLocalStream = (threadId: string, prompt: string, extended: boolean, base: Message[]) => {
    const startedAt = Date.now();
    const reply: Message = { ...createDemoReply(prompt, extended), id: crypto.randomUUID() };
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
                  status: complete ? ('complete' as const) : ('streaming' as const),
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
        setTelemetry({
          promptTokens: estimateMessagesTokens(base),
          completionTokens: estimateTokens(reply.content),
          totalTokens: estimateMessagesTokens(base) + estimateTokens(reply.content),
          latencyMs: Math.max(0, Date.now() - startedAt),
          mode: 'synthesizer',
        });
      }
    }, 24);
  };

  /** Live POST /api/chat SSE streaming with a clean local fallback. */
  const runSseStream = async ({
    threadId,
    prompt,
    extended,
    base,
    modelId,
    systemInstructions,
    webSearch = false,
  }: StartGenerationArgs) => {
    const controller = new AbortController();
    abortRef.current = controller;
    const startedAt = Date.now();
    const replyId = crypto.randomUUID();
    job.current = { threadId, messageId: replyId };
    setStreaming(true);
    setState((s) => ({
      ...s,
      conversations: {
        ...s.conversations,
        [threadId]: [
          ...base,
          {
            id: replyId,
            role: 'assistant' as const,
            content: '',
            status: 'streaming' as const,
            ...(webSearch ? { search: { status: 'searching' as const } } : {}),
          },
        ],
      },
    }));

    let receivedText = false;
    let openedArtifact = false;
    let accumulatedText = '';
    // Collected through the event callback; read back after the stream ends.
    const metas: StreamTelemetry[] = [];

    const history: ChatMessage[] = [
      ...(systemInstructions.trim()
        ? [{ role: 'system' as const, content: systemInstructions.trim() }]
        : []),
      ...base
        .filter((message) => message.content.trim())
        .map((message) => ({ role: message.role, content: message.content })),
    ];

    const finish = () => {
      patchMessage(threadId, replyId, (m) => ({ ...m, status: 'complete' }));
      clearJob();
      const meta = metas[0];
      if (meta) {
        setTelemetry(meta);
        return;
      }
      const promptTokens = estimateMessagesTokens(base);
      const completionTokens = estimateTokens(accumulatedText);
      setTelemetry({
        promptTokens,
        completionTokens,
        totalTokens: promptTokens + completionTokens,
        latencyMs: Math.max(0, Date.now() - startedAt),
        mode: 'synthesizer',
      });
    };

    const latestProvider = safeReadProviderState();
    setProviderState(latestProvider);
    const tier = toProviderTier(modelId);
    const providerHeaders = activeProviderHeaders(latestProvider, tier);
    const providerConfig = activeProviderConfig(latestProvider, tier);
    const requestHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    };
    providerHeaders.forEach((value, key) => {
      requestHeaders[key] = value;
    });
    const combinedSystemInstructions = buildSystemInstructionsWithMemory(systemInstructions);

    try {
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: requestHeaders,
        body: JSON.stringify({
          messages: history,
          modelId,
          extendedThinking: extended,
          ...(webSearch ? { webSearch: true } : {}),
          ...(combinedSystemInstructions ? { systemInstructions: combinedSystemInstructions } : {}),
          ...(providerConfig ? { providerConfig } : {}),
        }),
        signal: controller.signal,
      });

      const contentType = response.headers.get('content-type') ?? '';
      if (!response.ok || !response.body || !contentType.includes('text/event-stream')) {
        if (webSearch) throw new SearchRequestFailed(await searchRequestFailureCode(response));
        throw new Error('The chat stream is unavailable.');
      }

      await readSseStream(response, controller.signal, (event) => {
        if (controller.signal.aborted) return;
        switch (event.type) {
          case 'reasoning':
            patchMessage(threadId, replyId, (m) => ({
              ...m,
              thoughts: [...(m.thoughts ?? []), event.step],
            }));
            break;
          case 'delta':
            receivedText = true;
            accumulatedText += event.content;
            patchMessage(threadId, replyId, (m) => ({ ...m, content: m.content + event.content }));
            break;
          case 'artifact': {
            const artifact: Artifact = {
              id: event.artifact.id,
              title: event.artifact.title,
              language: event.artifact.language,
              code: event.artifact.code,
            };
            patchMessage(threadId, replyId, (m) => ({ ...m, artifact }));
            if (!openedArtifact) {
              openedArtifact = true;
              onArtifactRef.current?.(artifact);
            }
            break;
          }
          case 'meta':
            metas.push({ ...event.usage });
            setTelemetry(event.usage);
            break;
          case 'search': {
            const parsed = sanitizeSearchState(event);
            if (!parsed) break;
            // An error without a usable code still gets an honest, retryable message.
            const next: SearchState =
              parsed.status === 'error' && !parsed.error
                ? {
                    ...parsed,
                    error: {
                      code: 'provider_error',
                      message: WEB_SEARCH_ERROR_MESSAGES.provider_error,
                    },
                  }
                : parsed;
            patchMessage(threadId, replyId, (m) => ({
              ...m,
              search: { ...next, sources: next.sources ?? m.search?.sources },
            }));
            break;
          }
          case 'done':
            break;
        }
      });

      if (controller.signal.aborted) return;
      finish();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (receivedText) {
        // The stream broke mid-response: keep the partial answer.
        finish();
        return;
      }
      if (webSearch) {
        // A search turn must never fall back to an ungrounded local answer.
        const code: WebSearchErrorCode =
          error instanceof SearchRequestFailed
            ? error.code
            : typeof navigator !== 'undefined' && navigator.onLine === false
              ? 'offline'
              : 'network_error';
        patchMessage(threadId, replyId, (m) => ({
          ...m,
          search: {
            status: 'error',
            ...(m.search?.sources ? { sources: m.search.sources } : {}),
            error: { code, message: WEB_SEARCH_ERROR_MESSAGES[code] },
          },
        }));
        finish();
        return;
      }
      // Could not reach /api/chat — fall back to local streaming synthesis.
      if (abortRef.current === controller) abortRef.current = null;
      job.current = null;
      setState((s) => ({
        ...s,
        conversations: {
          ...s.conversations,
          [threadId]: (s.conversations[threadId] ?? []).filter((m) => m.id !== replyId),
        },
      }));
      runLocalStream(threadId, prompt, extended, base);
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  };

  const startGeneration = (args: StartGenerationArgs) => {
    if (args.webSearch || shouldUseSse(transport)) void runSseStream(args);
    else runLocalStream(args.threadId, args.prompt, args.extended, args.base);
  };

  const send = (content: string, extended: boolean, webSearch = false) => {
    if (!content.trim() || job.current || content.length > 20000) return false;
    const prompt = content.trim();
    const threadId = state.activeId ?? crypto.randomUUID();
    const base = [
      ...(state.conversations[threadId] ?? []),
      {
        id: crypto.randomUUID(),
        role: 'user' as const,
        content: prompt,
        ...(webSearch ? { webSearch: true } : {}),
      },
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
                  title:
                    t.title === 'Untitled thread' || t.title === 'New thread'
                      ? prompt.slice(0, 48)
                      : t.title,
                }
              : t,
          )
        : [
            {
              id: threadId,
              title: prompt.slice(0, 48),
              group: 'Today',
              updatedAt: new Date().toISOString(),
              modelId: s.modelId,
            },
            ...s.threads,
          ],
    }));
    startGeneration({
      threadId,
      prompt,
      extended,
      base,
      modelId: state.modelId,
      systemInstructions: state.settings.systemInstructions,
      webSearch,
    });
    return true;
  };

  const revise = (messageId: string, content?: string, extended?: boolean) => {
    if (!state.activeId || job.current) return;
    const messages = state.conversations[state.activeId] ?? [];
    const index = messages.findIndex((m) => m.id === messageId);
    const userIndex = messages[index]?.role === 'user' ? index : index - 1;
    if (userIndex < 0 || messages[userIndex]?.role !== 'user') return;
    const base = messages.slice(0, userIndex + 1);
    if (content !== undefined) base[userIndex] = { ...base[userIndex], content };
    startGeneration({
      threadId: state.activeId,
      prompt: base[userIndex].content,
      extended: extended ?? state.settings.defaultExtendedThinking,
      base,
      modelId: state.modelId,
      systemInstructions: state.settings.systemInstructions,
      // Edits and retries keep the mode the turn was originally sent with.
      webSearch: base[userIndex].webSearch === true,
    });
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
    setState((s) => {
      const active = s.threads.find((t) => t.id === s.activeId);
      const activeMessages = s.activeId ? (s.conversations[s.activeId] ?? []) : [];
      if (active && activeMessages.length === 0) {
        // The active thread is already empty: reuse/focus it instead of stacking duplicates.
        return s;
      }
      const id = crypto.randomUUID();
      return {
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
      };
    });
  }, []);

  const updateSettings = useCallback((patch: Partial<WorkspaceSettings>) => {
    setState((s) => ({ ...s, settings: { ...s.settings, ...patch } }));
  }, []);

  const clearDemoThreads = useCallback(() => {
    stop();
    const currentProvider = safeReadProviderState();
    try {
      const updated = setCleanMode(localStorage, currentProvider, true);
      setProviderState(updated);
    } catch {
      setProviderState({ ...currentProvider, cleanMode: true });
    }
    setState((s) => stripDemoThreads(s));
    setTelemetry(null);
  }, [stop]);

  const reset = () => {
    stop();
    const currentProvider = safeReadProviderState();
    if (currentProvider.cleanMode) {
      const nextProvider = { ...currentProvider, cleanMode: false };
      try {
        saveProviderState(localStorage, nextProvider);
      } catch {
        // Ignore storage write failure when resetting in-memory demo threads.
      }
      setProviderState(nextProvider);
    }
    setState(initialState());
    setStorageError(false);
    setTelemetry(null);
  };

  return {
    state,
    setState,
    ready,
    storageError,
    streaming,
    telemetry,
    activeProvider,
    cleanMode,
    isLiveMode,
    modeLabel,
    updateSettings,
    send,
    stop,
    revise,
    branch,
    newThread,
    clearDemoThreads,
    reset,
  };
}
