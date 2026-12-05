'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useThemePreference } from '@/features/settings/use-theme-preference';
import { toast } from 'sonner';
import { Button, Dialog, Input } from '@/components/ui';
import { useWorkspace, type WorkspaceError } from '@/hooks/use-workspace';
import { isTabletViewport } from '@/lib/utils';
import { useSpeculativeInput } from '@/hooks/useSpeculativeInput';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { IntroShader } from '@/components/chat/IntroShader';
import { MessageList } from '@/components/chat/MessageList';
import { WorkbenchPanel } from '@/components/chat/WorkbenchPanel';
import type { Artifact, Message, Thread } from '@/types/workspace';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { CommandPalette } from './CommandPalette';
import { OfflineBanner } from './OfflineBanner';
import { ShortcutsDialog } from './ShortcutsDialog';

const EMPTY_MESSAGES: Message[] = [];

export function WorkspaceShell() {
  const { data: preferences, setThemePreference } = useThemePreference();
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const handleWorkspaceError = useCallback((error: WorkspaceError) => {
    toast.error(error.message);
  }, []);
  const engine = useWorkspace({ onArtifact: setArtifact, onError: handleWorkspaceError });
  const {
    state,
    setState,
    streaming,
    send,
    stop,
    steerResearch,
    revise,
    branch,
    newThread: createThread,
    reset: resetWorkspace,
    storageError,
  } = engine;
  const { threads, activeId, modelId, settings } = state;
  const messages: Message[] = state.conversations[activeId ?? ''] ?? EMPTY_MESSAGES;

  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    if (isTabletViewport()) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCollapsed(true);
    }
  }, []);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editing, setEditing] = useState<Thread | null>(null);
  const [title, setTitle] = useState('');
  const [extended, setExtended] = useState(settings.defaultExtendedThinking);
  const [webSearch, setWebSearch] = useState(false);
  const [deepResearch, setDeepResearch] = useState(false);
  const [trackedDefault, setTrackedDefault] = useState(settings.defaultExtendedThinking);
  const [hasEverSent, setHasEverSent] = useState(() => messages.length > 0);

  useEffect(() => {
    if (messages.length > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setHasEverSent(true);
    }
  }, [messages.length]);

  // Speculative pre-execution: predicts the answer opening while the user types,
  // so a matching send can render text at once instead of waiting for first token.
  // Context is read through a ref by the hook, so the callback stays stable.
  const speculation = useSpeculativeInput({
    getContext: () => ({
      modelId,
      extendedThinking: extended,
      webSearch,
      deepResearch,
      responseStyle: preferences.chat.responseStyle,
      threadId: activeId,
    }),
  });
  const speculationRef = useRef(speculation);
  useEffect(() => {
    speculationRef.current = speculation;
  });
  // The composer only forwards (text, extended, webSearch, deepResearch); the hit is
  // attached here so `useWorkspace.send` keeps its positional signature for other callers.
  // Deep Research turns never consume speculation: the run streams from its own endpoint,
  // so a chat-oriented speculative prefix must not be applied to it.
  const sendWithSpeculation = useCallback(
    (
      content: string,
      sendExtended: boolean,
      sendWebSearch: boolean,
      sendDeepResearch = false,
    ) => {
      const hit = sendDeepResearch ? null : speculationRef.current.consume(content);
      const sent = send(content, sendExtended, sendWebSearch, hit ?? undefined, sendDeepResearch);
      if (sent) setHasEverSent(true);
      return sent;
    },
    [send],
  );

  const extendedRef = useRef(extended);
  const stateRef = useRef(state);
  const artifactRef = useRef(artifact);
  const messagesRef = useRef(messages);

  useEffect(() => {
    extendedRef.current = extended;
    stateRef.current = state;
    artifactRef.current = artifact;
    messagesRef.current = messages;
  });

  // Re-align the composer's extended-thinking default when the setting changes.
  if (settings.defaultExtendedThinking !== trackedDefault) {
    setTrackedDefault(settings.defaultExtendedThinking);
    setExtended(settings.defaultExtendedThinking);
  }

  // Apply local preferences immediately and again after account sync completes.
  useEffect(() => {
    // Synchronize composer defaults with the external settings store.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setExtended(preferences.chat.defaultExtendedThinking);
    setWebSearch(preferences.chat.webSearchDefault);
    if (!preferences.chat.deepResearchDefault) setDeepResearch(false);
    else setDeepResearch(true);
  }, [
    preferences.chat.defaultExtendedThinking,
    preferences.chat.webSearchDefault,
    preferences.chat.deepResearchDefault,
  ]);

  const toggle = useCallback(() => {
    if (window.innerWidth < 768) setDrawer((v) => !v);
    else setCollapsed((v) => !v);
  }, []);

  const newThread = useCallback(() => {
    createThread();
    setDrawer(false);
    setArtifact(null);
  }, [createThread]);

  const toggleWorkbench = useCallback(() => {
    if (artifactRef.current) {
      setArtifact(null);
      return;
    }
    const latest = [...messagesRef.current].reverse().find((message) => message.artifact);
    if (latest?.artifact) setArtifact(latest.artifact);
    else toast('No artifact in this thread yet.');
  }, []);

  // Settings lives at /settings. useRouter throws outside the App Router
  // (unit tests render the shell without one), so fall back to a hard
  // navigation there instead of crashing.
  let router: ReturnType<typeof useRouter> | null = null;
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    router = useRouter();
  } catch {
    router = null;
  }
  const openSettings = useCallback(() => {
    if (router) router.push('/settings');
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination -- Hard navigation is the intentional fallback when the App Router is unavailable (unit tests render the shell without one).
    else window.location.assign('/settings');
  }, [router]);

  useShortcuts({
    'command-palette': () => setPalette((v) => !v),
    'toggle-sidebar': toggle,
    'new-chat': newThread,
    'toggle-workbench': toggleWorkbench,
    'shortcuts-dialog': () => setShortcutsOpen(true),
    'settings-dialog': openSettings,
    'toggle-extended': () => setExtended((v) => !v),
    'stop-generation': stop,
  });

  const select = useCallback(
    (id: string) => {
      setArtifact(null);
      setState((s) => ({
        ...s,
        activeId: id,
        modelId: s.threads.find((t) => t.id === id)?.modelId ?? 'kavora',
      }));
      setDrawer(false);
    },
    [setState],
  );

  const openSearchPalette = useCallback(() => {
    setDrawer(false);
    setPalette(true);
  }, []);
  const openShortcuts = useCallback(() => setShortcutsOpen(true), []);
  const pinThread = useCallback(
    (id: string) =>
      setState((s) => ({
        ...s,
        threads: s.threads.map((t) =>
          t.id === id ? { ...t, group: t.group === 'Pinned' ? 'Today' : 'Pinned' } : t,
        ),
      })),
    [setState],
  );
  const renameThread = useCallback((thread: Thread) => {
    setEditing(thread);
    setTitle(thread.title);
  }, []);
  const removeThread = useCallback(
    (id: string) => {
      stop();
      setArtifact(null);
      setState((s) => {
        const conversations = { ...s.conversations };
        delete conversations[id];
        return {
          ...s,
          threads: s.threads.filter((t) => t.id !== id),
          conversations,
          activeId: s.activeId === id ? null : s.activeId,
        };
      });
      toast.success('Thread deleted');
    },
    [setState, stop],
  );
  const resetThreads = useCallback(() => {
    resetWorkspace();
    setArtifact(null);
    toast.success('Conversation history cleared');
  }, [resetWorkspace]);

  const selectModel = useCallback(
    (id: string) => {
      setState((s) => ({
        ...s,
        modelId: id,
        threads: s.threads.map((t) => (t.id === s.activeId ? { ...t, modelId: id } : t)),
      }));
    },
    [setState],
  );

  const handleRevise = useCallback(
    (id: string, text?: string) => revise(id, text, extendedRef.current),
    [revise],
  );

  const handleBranch = useCallback(
    (id: string) => {
      branch(id);
      setArtifact(null);
    },
    [branch],
  );

  const renderSidebar = (isCollapsed: boolean) => (
    <Sidebar
      threads={threads}
      activeId={activeId}
      collapsed={isCollapsed}
      toggle={toggle}
      newThread={newThread}
      search={openSearchPalette}
      select={select}
      pin={pinThread}
      rename={renameThread}
      remove={removeThread}
      reset={resetThreads}
      setTheme={setThemePreference}
      openSettings={openSettings}
      openShortcuts={openShortcuts}
    />
  );

  const composer = (
    <ComposerDock
      streaming={streaming}
      onSend={sendWithSpeculation}
      onDraftChange={speculation.updateDraft}
      onStop={stop}
      extended={extended}
      onExtendedChange={setExtended}
      webSearch={webSearch}
      onWebSearchChange={(value: boolean) => {
        setWebSearch(value);
        if (value) setDeepResearch(false);
      }}
      deepResearch={deepResearch}
      onDeepResearchChange={(value: boolean) => {
        setDeepResearch(value);
        if (value) setWebSearch(false);
      }}
      modelId={modelId}
      onSelectModel={selectModel}
    />
  );

  const activeThread = threads.find((t) => t.id === activeId);
  const activeThreadTitle =
    activeThread && (messages.length > 0 || activeThread.title.trim().toLowerCase() !== 'new thread')
      ? activeThread.title
      : undefined;

  return (
    <div className="workspace kv-shell flex h-dvh min-h-0 w-full overflow-hidden">
      {/* The collapsed rail stays visible and focusable (its icon buttons are
          the only way back to New chat, Search, Theme and Settings), so it must
          stay in the accessibility tree — an aria-hidden region that still
          contains focusable controls is a WCAG 4.1.2 failure. On mobile the
          aside is display:none via CSS, which already removes it from both the
          tab order and the a11y tree. */}
      <aside
        className={`desktop-sidebar hidden shrink-0 overflow-hidden transition-[width] md:flex ${
          collapsed
            ? 'collapsed md:w-16! md:translate-x-0! md:opacity-100! md:visible! md:pointer-events-auto!'
            : 'md:w-[var(--sidebar-width)]!'
        }`}
      >
        {renderSidebar(collapsed)}
      </aside>
      {drawer && (
        <div
          aria-hidden="true"
          data-testid="mobile-drawer-backdrop"
          className="fixed inset-0 z-40 bg-[var(--overlay)] md:hidden"
          onClick={() => setDrawer(false)}
        />
      )}
      <Dialog
        drawer
        open={drawer}
        onOpenChange={setDrawer}
        title="Workspace navigation"
        contentClassName="backdrop:bg-[var(--overlay)] bg-[var(--surface)] border-r border-[var(--hairline)] max-w-80"
      >
        {renderSidebar(false)}
      </Dialog>
      <div className="stage flex flex-1 flex-col min-w-0 min-h-0">
        <OfflineBanner />
        <TopBar
          collapsed={collapsed}
          toggle={toggle}
          modelId={modelId}
          selectModel={selectModel}
          threadTitle={activeThreadTitle}
          messages={messages}
          showModelPicker={false}
        />
        <main
          className={`chat-main relative flex flex-1 flex-col min-h-0 overflow-hidden ${messages.length ? 'has-messages' : 'is-empty'}`}
        >
          <h1 className="sr-only">
            {activeThread?.title ?? 'Start a new thread'}
          </h1>
          {storageError && (
            <p className="storage-notice kv-storage-notice" role="status">
              Local storage is unavailable or unreadable. Keep this tab open to retain your changes.
            </p>
          )}
          {!messages.length && !hasEverSent && (
            <div className="kv-empty-stage" aria-hidden="true">
              <IntroShader active={!messages.length && !hasEverSent} />
            </div>
          )}
          {messages.length > 0 ? (
            <MessageList
              key={activeId}
              messages={messages}
              busy={streaming}
              onOpen={setArtifact}
              onRevise={handleRevise}
              onBranch={handleBranch}
              onSteerResearch={steerResearch}
            />
          ) : (
            <div className="kv-welcome-spacer" aria-hidden="true" />
          )}
          <div className={messages.length > 0 ? 'dock-anchor kv-dock mt-auto w-full shrink-0 bg-[var(--bg)]' : 'welcome kv-welcome flex w-full flex-col items-center'}>
            {!messages.length && (
              <h2 className={`kv-greeting ${!hasEverSent ? 'kv-intro-reveal' : ''}`}>
                What are you working on?
              </h2>
            )}
            <div className={`w-full ${!messages.length && !hasEverSent ? 'kv-intro-reveal' : ''}`}>
              {composer}
            </div>
          </div>
          {!messages.length && <div className="kv-welcome-spacer" aria-hidden="true" />}
        </main>
      </div>
      {artifact && <WorkbenchPanel artifact={artifact} onClose={() => setArtifact(null)} />}
      {palette && (
        <CommandPalette
          open
          close={() => setPalette(false)}
          threads={threads}
          select={select}
          newThread={newThread}
          toggle={toggle}
          setTheme={setThemePreference}
          openSettings={openSettings}
          openShortcuts={openShortcuts}
        />
      )}
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <Dialog
        open={!!editing}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title="Rename thread"
        contentClassName="rounded-2xl border border-[var(--hairline)] bg-[var(--elevated)] text-[var(--text)] shadow-[var(--shadow-lg)]"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            setState((s) => ({
              ...s,
              threads: s.threads.map((t) =>
                t.id === editing?.id
                  ? { ...t, title: title.trim(), updatedAt: new Date().toISOString() }
                  : t,
              ),
            }));
            setEditing(null);
          }}
        >
          <label htmlFor="thread-title">Thread title</label>
          <Input
            id="thread-title"
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
          <Button className="action primary kv-dialog-primary" type="submit" disabled={!title.trim()}>
            Save changes
          </Button>
        </form>
      </Dialog>
    </div>
  );
}
