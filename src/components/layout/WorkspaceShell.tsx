'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { Button, Dialog, Input } from '@/components/ui';
import { createExportedSession } from '@/lib/session-export';
import {
  buildSessionExport,
  buildWorkspaceExport,
  downloadTextFile,
  parseImportedSessions,
  readTextFile,
  toWorkspaceModelId,
  type ExportFormat,
} from '@/lib/session-io';
import { useWorkspace, type WorkspaceError } from '@/hooks/use-workspace';
import { useShortcuts } from '@/hooks/use-shortcuts';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { MessageList } from '@/components/chat/MessageList';
import { PromptMinimap } from '@/components/chat/PromptMinimap';
import { WorkbenchPanel } from '@/components/chat/WorkbenchPanel';
import type { Artifact, Message, Thread } from '@/types/workspace';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { CommandPalette } from './CommandPalette';
import { OfflineBanner } from './OfflineBanner';
import { SettingsDialog } from './SettingsDialog';
import { ShortcutsDialog } from './ShortcutsDialog';

const EMPTY_MESSAGES: Message[] = [];

export function WorkspaceShell() {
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
    revise,
    branch,
    newThread: createThread,
    reset: resetWorkspace,
    storageError,
    updateSettings,
  } = engine;
  const { threads, activeId, modelId, settings } = state;
  const messages: Message[] = state.conversations[activeId ?? ''] ?? EMPTY_MESSAGES;

  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editing, setEditing] = useState<Thread | null>(null);
  const [title, setTitle] = useState('');
  const [extended, setExtended] = useState(settings.defaultExtendedThinking);
  const [webSearch, setWebSearch] = useState(false);
  const [trackedDefault, setTrackedDefault] = useState(settings.defaultExtendedThinking);
  const importInput = useRef<HTMLInputElement>(null);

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

  const toggle = useCallback(() => {
    if (window.innerWidth < 768) setDrawer((v) => !v);
    else setCollapsed((v) => !v);
  }, []);

  const newThread = useCallback(() => {
    createThread();
    setDrawer(false);
    setArtifact(null);
  }, [createThread]);

  const { setTheme } = useTheme();

  const toggleWorkbench = useCallback(() => {
    if (artifactRef.current) {
      setArtifact(null);
      return;
    }
    const latest = [...messagesRef.current].reverse().find((message) => message.artifact);
    if (latest?.artifact) setArtifact(latest.artifact);
    else toast('No artifact in this thread yet.');
  }, []);

  useShortcuts({
    'command-palette': () => setPalette((v) => !v),
    'toggle-sidebar': toggle,
    'new-chat': newThread,
    'toggle-workbench': toggleWorkbench,
    'shortcuts-dialog': () => setShortcutsOpen(true),
    'settings-dialog': () => setSettingsOpen(true),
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

  const exportSession = useCallback((thread: Thread, format: ExportFormat) => {
    try {
      const built = buildSessionExport(
        { thread, messages: stateRef.current.conversations[thread.id] ?? [] },
        format,
      );
      downloadTextFile(built.filename, built.content, built.mimeType);
      toast.success(`Exported ${built.filename}`);
    } catch {
      toast.error('Could not export this thread.');
    }
  }, []);

  const exportActiveThread = useCallback(
    (format: ExportFormat) => {
      const current = stateRef.current;
      const thread = current.threads.find((t) => t.id === current.activeId);
      if (!thread) {
        toast.error('Open a thread to export.');
        return;
      }
      exportSession(thread, format);
    },
    [exportSession],
  );

  const exportAllSessions = useCallback(() => {
    try {
      const current = stateRef.current;
      const sessions = current.threads.map((thread) =>
        createExportedSession({ thread, messages: current.conversations[thread.id] ?? [] }),
      );
      downloadTextFile(
        'kavora-workspace.json',
        buildWorkspaceExport(sessions),
        'application/json; charset=utf-8',
      );
      toast.success('Workspace exported');
    } catch {
      toast.error('Could not export the workspace.');
    }
  }, []);

  const importSessions = useCallback(
    async (file: File) => {
      try {
        const raw = await readTextFile(file);
        const sessions = parseImportedSessions(raw);
        if (!sessions) {
          toast.error('That file is not a valid Kavora session export.');
          return;
        }
        setState((s) => {
          let nextThreads = [...s.threads];
          const conversations = { ...s.conversations };
          for (const session of sessions) {
            if (nextThreads.length >= 100) break;
            let id = session.thread.id;
            if (nextThreads.some((t) => t.id === id) || conversations[id]) {
              id = crypto.randomUUID();
            }
            nextThreads = [
              {
                id,
                title: session.thread.title || 'Imported conversation',
                group: 'Today',
                updatedAt: session.thread.updatedAt,
                modelId: toWorkspaceModelId(session.thread.modelId),
              },
              ...nextThreads,
            ];
            conversations[id] = session.messages.map((m): Message => ({
              id: m.id,
              role: m.role,
              content: m.content,
              ...(m.thoughts && m.thoughts.length > 0 ? { thoughts: m.thoughts } : {}),
              ...(m.artifact
                ? {
                    artifact: {
                      id: m.artifact.id,
                      title: m.artifact.title,
                      language: m.artifact.language,
                      code: m.artifact.code,
                    },
                  }
                : {}),
              ...(m.status ? { status: m.status } : {}),
            }));
          }
          return { ...s, threads: nextThreads, conversations };
        });
        toast.success(
          sessions.length === 1 ? 'Session imported' : `${sessions.length} sessions imported`,
        );
      } catch {
        toast.error('Could not read that file.');
      }
    },
    [setState],
  );

  const openImportPicker = useCallback(() => importInput.current?.click(), []);
  const openSearchPalette = useCallback(() => {
    setDrawer(false);
    setPalette(true);
  }, []);
  const openSettings = useCallback(() => setSettingsOpen(true), []);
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
      setTheme={setTheme}
      exportThread={exportSession}
      openSettings={openSettings}
      openShortcuts={openShortcuts}
    />
  );

  const composer = (
    <ComposerDock
      key={activeId}
      streaming={streaming}
      onSend={send}
      onStop={stop}
      extended={extended}
      onExtendedChange={setExtended}
      webSearch={webSearch}
      onWebSearchChange={setWebSearch}
    />
  );

  const activeThread = threads.find((t) => t.id === activeId);
  const activeThreadTitle =
    activeThread && (messages.length > 0 || activeThread.title.trim().toLowerCase() !== 'new thread')
      ? activeThread.title
      : undefined;

  return (
    <div className="workspace flex h-dvh min-h-0 w-full overflow-hidden">
      <aside
        className={`desktop-sidebar hidden shrink-0 overflow-hidden transition-[width] md:flex ${
          collapsed
            ? 'collapsed md:w-14! md:translate-x-0! md:opacity-100! md:visible! md:pointer-events-auto!'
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
        contentClassName="backdrop:bg-[var(--overlay)] bg-[var(--surface)] border-r border-[var(--hairline)]"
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
          onExport={exportActiveThread}
          onImport={openImportPicker}
        />
        <main
          className={`chat-main relative flex flex-1 flex-col min-h-0 overflow-hidden ${messages.length ? 'has-messages' : 'is-empty'}`}
        >
          <h1 className="sr-only">
            {activeThread?.title ?? 'Start a new thread'}
          </h1>
          {storageError && (
            <p className="storage-notice" role="status">
              Local storage is unavailable or unreadable. Keep this tab open to retain your changes.
            </p>
          )}
          {messages.length > 0 ? (
            <>
              <MessageList
                key={activeId}
                messages={messages}
                busy={streaming}
                onOpen={setArtifact}
                onRevise={handleRevise}
                onBranch={handleBranch}
              />
              <PromptMinimap messages={messages} />
              <div className="dock-anchor mt-auto w-full shrink-0 bg-[var(--bg)]">{composer}</div>
            </>
          ) : (
            <div className="welcome my-auto flex min-h-0 w-full flex-1 flex-col items-center justify-center px-4 py-8">
              <div className="welcome-inner flex w-full max-w-3xl flex-col items-center gap-6">
                <h2 className="text-center font-sans text-2xl leading-8 font-medium tracking-tight text-[var(--text)]">
                  What can I help with?
                </h2>
                <div className="w-full">{composer}</div>
              </div>
            </div>
          )}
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
          setTheme={setTheme}
          onExportMarkdown={() => exportActiveThread('markdown')}
          onExportJson={() => exportActiveThread('json')}
          onImportSession={openImportPicker}
          openSettings={openSettings}
          openShortcuts={openShortcuts}
        />
      )}
      <SettingsDialog
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        settings={settings}
        onChange={updateSettings}
        onExportAll={exportAllSessions}
        onImport={importSessions}
        onReset={() => {
          resetWorkspace();
          setArtifact(null);
          setSettingsOpen(false);
          toast.success('Workspace reset');
        }}
      />
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
      <input
        ref={importInput}
        className="sr-only"
        type="file"
        tabIndex={-1}
        aria-label="Import JSON session file"
        accept=".json,application/json"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) void importSessions(file);
        }}
      />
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
          <Button className="action primary" type="submit" disabled={!title.trim()}>
            Save changes
          </Button>
        </form>
      </Dialog>
    </div>
  );
}
