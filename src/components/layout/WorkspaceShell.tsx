'use client';
import { useCallback, useRef, useState } from 'react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { Button, Dialog, Input } from '@/components/ui';
import { starterPrompts } from '@/lib/mock-threads';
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
import { useWorkspace } from '@/hooks/use-workspace';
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

export function WorkspaceShell() {
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const engine = useWorkspace({ onArtifact: setArtifact });
  const {
    state,
    setState,
    streaming,
    send,
    stop,
    revise,
    branch,
    storageError,
    telemetry,
    updateSettings,
  } = engine;
  const { threads, activeId, modelId, settings } = state;
  const messages: Message[] = state.conversations[activeId ?? ''] ?? [];
  const setThreads = (update: Thread[] | ((threads: Thread[]) => Thread[])) =>
    setState((s) => ({ ...s, threads: typeof update === 'function' ? update(s.threads) : update }));
  const setActiveId = (id: string | null) => setState((s) => ({ ...s, activeId: id }));
  const setModelId = (id: string) => setState((s) => ({ ...s, modelId: id }));
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [editing, setEditing] = useState<Thread | null>(null);
  const [title, setTitle] = useState('');
  const [extended, setExtended] = useState(settings.defaultExtendedThinking);
  const [trackedDefault, setTrackedDefault] = useState(settings.defaultExtendedThinking);
  const importInput = useRef<HTMLInputElement>(null);

  // Re-align the composer's extended-thinking default when the setting changes.
  if (settings.defaultExtendedThinking !== trackedDefault) {
    setTrackedDefault(settings.defaultExtendedThinking);
    setExtended(settings.defaultExtendedThinking);
  }

  const toggle = useCallback(() => {
    if (window.innerWidth < 768) setDrawer((v) => !v);
    else setCollapsed((v) => !v);
  }, []);
  const createThread = engine.newThread;
  const newThread = useCallback(() => {
    createThread();
    setDrawer(false);
    setArtifact(null);
  }, [createThread]);
  const { setTheme } = useTheme();

  const toggleWorkbench = () => {
    if (artifact) {
      setArtifact(null);
      return;
    }
    const latest = [...messages].reverse().find((message) => message.artifact);
    if (latest?.artifact) setArtifact(latest.artifact);
    else toast('No artifact in this thread yet.');
  };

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

  const select = (id: string) => {
    setArtifact(null);
    setActiveId(id);
    setModelId(threads.find((t) => t.id === id)?.modelId ?? 'kavora');
    setDrawer(false);
  };

  const exportSession = (thread: Thread, format: ExportFormat) => {
    try {
      const built = buildSessionExport(
        { thread, messages: state.conversations[thread.id] ?? [] },
        format,
      );
      downloadTextFile(built.filename, built.content, built.mimeType);
      toast.success(`Exported ${built.filename}`);
    } catch {
      toast.error('Could not export this thread.');
    }
  };

  const exportActiveThread = (format: ExportFormat) => {
    const thread = threads.find((t) => t.id === activeId);
    if (!thread) {
      toast.error('Open a thread to export.');
      return;
    }
    exportSession(thread, format);
  };

  const exportAllSessions = () => {
    try {
      const sessions = threads.map((thread) =>
        createExportedSession({ thread, messages: state.conversations[thread.id] ?? [] }),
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
  };

  const importSessions = async (file: File) => {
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
  };

  const openImportPicker = () => importInput.current?.click();

  const sidebar = (
    <Sidebar
      threads={threads}
      activeId={activeId}
      toggle={toggle}
      newThread={newThread}
      search={() => {
        setDrawer(false);
        setPalette(true);
      }}
      select={select}
      pin={(id) =>
        setThreads((ts) =>
          ts.map((t) =>
            t.id === id ? { ...t, group: t.group === 'Pinned' ? 'Today' : 'Pinned' } : t,
          ),
        )
      }
      rename={(thread) => {
        setEditing(thread);
        setTitle(thread.title);
      }}
      remove={(id) => {
        stop();
        setArtifact(null);
        setState((s) => {
          const conversations = { ...s.conversations };
          delete conversations[id];
          return { ...s, threads: s.threads.filter((t) => t.id !== id), conversations };
        });
        if (activeId === id) setActiveId(null);
        toast.success('Thread deleted');
      }}
      reset={() => {
        engine.reset();
        setArtifact(null);
        toast.success('Demo threads reset');
      }}
      setTheme={setTheme}
      exportThread={exportSession}
      openSettings={() => setSettingsOpen(true)}
      openShortcuts={() => setShortcutsOpen(true)}
    />
  );
  const selectModel = (id: string) => {
    setState((s) => ({
      ...s,
      modelId: id,
      threads: s.threads.map((t) => (t.id === s.activeId ? { ...t, modelId: id } : t)),
    }));
  };
  const composer = (
    <ComposerDock
      key={activeId}
      modelId={modelId}
      selectModel={selectModel}
      streaming={streaming}
      onSend={send}
      onStop={stop}
      extended={extended}
      onExtendedChange={setExtended}
    />
  );
  return (
    <div className="workspace">
      <aside
        aria-hidden={collapsed}
        inert={collapsed}
        className={`desktop-sidebar ${collapsed ? 'collapsed' : ''}`}
      >
        {sidebar}
      </aside>
      <Dialog drawer open={drawer} onOpenChange={setDrawer} title="Workspace navigation">
        {sidebar}
      </Dialog>
      <div className="stage">
        <OfflineBanner />
        <TopBar
          collapsed={collapsed}
          toggle={toggle}
          modelId={modelId}
          selectModel={selectModel}
          newThread={newThread}
          search={() => setPalette(true)}
          messages={messages}
          telemetry={telemetry}
          onExport={exportActiveThread}
          onImport={openImportPicker}
        />
        <main className={`chat-main ${messages.length ? 'has-messages' : 'is-empty'}`}>
          <h1 className="sr-only">
            {threads.find((t) => t.id === activeId)?.title ?? 'Start a new thread'}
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
                onRevise={(id, text) => revise(id, text, extended)}
                onBranch={(id) => {
                  branch(id);
                  setArtifact(null);
                }}
              />
              <PromptMinimap messages={messages} />
              <div className="dock-anchor">{composer}</div>
            </>
          ) : (
            <div className="welcome">
              <span className="welcome-mark" aria-hidden="true">
                K
              </span>
              <p className="eyebrow">A LITTLE CLARITY. A WORLD OF POSSIBILITY.</p>
              <h2>What are we building today?</h2>
              {composer}
              <div className="starter-prompts" aria-label="Starter prompts">
                {starterPrompts.map((item) => (
                  <Button
                    key={item.label}
                    className="starter-pill"
                    disabled={streaming}
                    onClick={() => send(item.prompt, extended)}
                  >
                    {item.label}
                    <span aria-hidden="true">↗</span>
                  </Button>
                ))}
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
          openSettings={() => setSettingsOpen(true)}
          openShortcuts={() => setShortcutsOpen(true)}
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
          engine.reset();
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
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!title.trim()) return;
            setThreads((ts) =>
              ts.map((t) =>
                t.id === editing?.id
                  ? { ...t, title: title.trim(), updatedAt: new Date().toISOString() }
                  : t,
              ),
            );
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
