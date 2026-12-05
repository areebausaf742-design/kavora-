'use client';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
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
import { TypedGreeting } from '@/components/chat/TypedGreeting';
import type { Message, Thread } from '@/types/workspace';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { OfflineBanner } from './OfflineBanner';

const CommandPalette = lazy(() =>
  import('./CommandPalette').then((module) => ({ default: module.CommandPalette })),
);
const ShortcutsDialog = lazy(() =>
  import('./ShortcutsDialog').then((module) => ({ default: module.ShortcutsDialog })),
);

const EMPTY_MESSAGES: Message[] = [];

export function WorkspaceShell() {
  const { data: preferences, setThemePreference } = useThemePreference();
  const handleWorkspaceError = useCallback((error: WorkspaceError) => {
    toast.error(error.message);
  }, []);
  const {
    snapshot,
    collapsed,
    setCollapsed,
    activeId,
    activeThread,
    messages,
    streaming,
    loading,
    storageError,
    newThread,
    selectThread,
    pinThread,
    renameThread,
    removeThread,
    clearHistory,
    setModel,
    setWebSearch,
    setDeepResearch,
    setThinkMode,
    send,
    reviseMessage,
    branchFromMessage,
    steerResearch,
    cancel,
  } = useWorkspace({ onError: handleWorkspaceError });
  const router = useRouter();
  const [palette, setPalette] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editing, setEditing] = useState<Thread | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [hasEverSent, setHasEverSent] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const speculativeInput = useSpeculativeInput();

  useEffect(() => {
    if (messages.length > 0) setHasEverSent(true);
  }, [messages.length]);

  const createThread = useCallback(() => {
    newThread();
    setHasEverSent(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  }, [newThread]);

  const handleSend = useCallback(
    (content: string, files?: File[]) => {
      setHasEverSent(true);
      return send(content, files);
    },
    [send],
  );

  const handleSelect = useCallback(
    (id: string) => {
      selectThread(id);
      setHasEverSent(true);
    },
    [selectThread],
  );

  const handleRevise = useCallback(
    (messageId: string, content: string) => {
      setHasEverSent(true);
      return reviseMessage(messageId, content);
    },
    [reviseMessage],
  );

  const handleBranch = useCallback(
    (messageId: string) => {
      setHasEverSent(true);
      return branchFromMessage(messageId);
    },
    [branchFromMessage],
  );

  const setTheme = useCallback(() => {
    const next = preferences.theme === 'dark' ? 'light' : 'dark';
    setThemePreference(next);
  }, [preferences.theme, setThemePreference]);

  const beginRename = useCallback((thread: Thread) => {
    setEditing(thread);
    setDraftTitle(thread.title);
  }, []);

  const commitRename = useCallback(() => {
    if (!editing) return;
    const next = draftTitle.trim();
    if (next) renameThread(editing.id, next);
    setEditing(null);
  }, [draftTitle, editing, renameThread]);

  useShortcuts({
    onNewThread: createThread,
    onToggleSidebar: () => setCollapsed((value) => !value),
    onSearch: () => setPalette(true),
    onOpenShortcuts: () => setShortcutsOpen(true),
    onEscape: () => {
      setPalette(false);
      setShortcutsOpen(false);
    },
    onSubmit: () => inputRef.current?.form?.requestSubmit(),
    enabled: !editing,
  });

  if (loading) {
    return <div className="kv-shell-loading" role="status" aria-label="Loading workspace" />;
  }

  const composerMessages = activeThread ? messages : EMPTY_MESSAGES;
  const isEmpty = composerMessages.length === 0;
  const showIntro = isEmpty && !hasEverSent;

  return (
    <div className="workspace kv-shell flex h-dvh-safe min-h-dvh-safe w-full overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      <aside
        className={`desktop-sidebar hidden shrink-0 overflow-hidden transition-[width] duration-[var(--duration-base)] md:block ${
          collapsed ? 'md:w-[var(--sidebar-rail-width)]!' : 'md:w-[var(--sidebar-width)]!'
        }`}
      >
        <Sidebar
          threads={snapshot.threads}
          activeId={activeId}
          collapsed={collapsed}
          toggle={() => setCollapsed((value) => !value)}
          newThread={createThread}
          search={() => setPalette(true)}
          select={handleSelect}
          pin={pinThread}
          rename={beginRename}
          remove={removeThread}
          clearHistory={() => {
            clearHistory();
            toast.success('Conversation history cleared');
          }}
          setTheme={setTheme}
          openSettings={() => router.push('/settings')}
          openShortcuts={() => setShortcutsOpen(true)}
        />
      </aside>

      {!collapsed && isTabletViewport() && (
        <button
          type="button"
          aria-label="Close sidebar"
          data-testid="mobile-drawer-backdrop"
          className="fixed inset-0 z-[var(--z-drawer)] bg-[var(--overlay)] md:hidden"
          onClick={() => setCollapsed(true)}
        />
      )}

      {!collapsed && (
        <aside className="fixed inset-y-0 left-0 z-[calc(var(--z-drawer)+1)] md:hidden">
          <Sidebar
            threads={snapshot.threads}
            activeId={activeId}
            collapsed={false}
            toggle={() => setCollapsed(true)}
            newThread={createThread}
            search={() => setPalette(true)}
            select={(id) => {
              handleSelect(id);
              setCollapsed(true);
            }}
            pin={pinThread}
            rename={beginRename}
            remove={removeThread}
            clearHistory={() => {
              clearHistory();
              toast.success('Conversation history cleared');
            }}
            setTheme={setTheme}
            openSettings={() => router.push('/settings')}
            openShortcuts={() => setShortcutsOpen(true)}
          />
        </aside>
      )}

      <section className="stage flex flex-1 flex-col min-w-0 min-h-0">
        <TopBar
          collapsed={collapsed}
          modelId={snapshot.settings.modelId}
          toggle={() => setCollapsed((value) => !value)}
          selectModel={setModel}
          threadTitle={activeThread?.title}
          messages={composerMessages}
        />
        <OfflineBanner />

        <main
          className={`chat-main relative flex min-h-0 flex-1 flex-col overflow-hidden ${
            isEmpty ? 'is-empty' : 'has-messages'
          }`}
        >
          <h1 className="sr-only">Kavora AI workspace</h1>
          {storageError && (
            <p className="storage-notice kv-storage-notice" role="status">
              Local storage is unavailable or unreadable. Keep this tab open to retain your changes.
            </p>
          )}
          {showIntro && (
            <div className="kv-empty-stage" aria-hidden="true">
              <IntroShader active={showIntro} />
            </div>
          )}

          {!isEmpty ? (
            <MessageList
              key={activeId}
              messages={composerMessages}
              busy={streaming}
              onRevise={handleRevise}
              onBranch={handleBranch}
              onSteerResearch={steerResearch}
            />
          ) : (
            <div className="kv-welcome-spacer" aria-hidden="true" />
          )}

          <div
            className={
              !isEmpty
                ? 'dock-anchor kv-dock mt-auto w-full shrink-0 bg-[var(--bg)]'
                : 'welcome kv-welcome flex w-full flex-col items-center'
            }
          >
            <div className="welcome-inner kv-welcome-inner flex w-full flex-col items-stretch">
              {isEmpty && (
                <h2 className={`kv-greeting ${showIntro ? 'kv-intro-reveal' : ''}`}>
                  <TypedGreeting />
                </h2>
              )}
              <div className={`w-full ${showIntro ? 'kv-intro-reveal' : ''}`}>
                <ComposerDock
                  inputRef={inputRef}
                  messages={composerMessages}
                  modelId={snapshot.settings.modelId}
                  webSearch={snapshot.settings.webSearch}
                  deepResearch={snapshot.settings.deepResearch}
                  thinkMode={snapshot.settings.thinkMode}
                  streaming={streaming}
                  speculativeInput={speculativeInput}
                  onSpeculativeInputChange={speculativeInput.setValue}
                  onModelChange={setModel}
                  onWebSearchChange={setWebSearch}
                  onDeepResearchChange={setDeepResearch}
                  onThinkModeChange={setThinkMode}
                  onSend={handleSend}
                  onCancel={cancel}
                />
              </div>
            </div>
          </div>
        </main>
      </section>

      <Suspense fallback={null}>
        <CommandPalette
          open={palette}
          close={() => setPalette(false)}
          threads={snapshot.threads}
          select={handleSelect}
          newThread={createThread}
          toggle={() => setCollapsed((value) => !value)}
          setTheme={setTheme}
          openSettings={() => router.push('/settings')}
          openShortcuts={() => setShortcutsOpen(true)}
        />
        <ShortcutsDialog open={shortcutsOpen} close={() => setShortcutsOpen(false)} />
      </Suspense>

      <Dialog
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title="Rename thread"
        footer={
          <>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button onClick={commitRename}>Save</Button>
          </>
        }
      >
        <Input
          value={draftTitle}
          onChange={(event) => setDraftTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commitRename();
          }}
          aria-label="Thread title"
          autoFocus
        />
      </Dialog>
    </div>
  );
}
