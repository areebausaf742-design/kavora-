'use client';
import { useCallback, useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { Button, Dialog, Input } from '@/components/ui';
import { starterPrompts } from '@/lib/mock-threads';
import { useWorkspace } from '@/hooks/use-workspace';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { MessageList } from '@/components/chat/MessageList';
import { WorkbenchPanel } from '@/components/chat/WorkbenchPanel';
import type { Artifact, Thread } from '@/types/workspace';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { CommandPalette } from './CommandPalette';
import { OfflineBanner } from './OfflineBanner';
export function WorkspaceShell() {
  const engine = useWorkspace();
  const { state, setState, streaming, send, stop, revise, branch, storageError } = engine;
  const { threads, activeId, modelId } = state;
  const setThreads = (update: Thread[] | ((threads: Thread[]) => Thread[])) =>
    setState((s) => ({ ...s, threads: typeof update === 'function' ? update(s.threads) : update }));
  const setActiveId = (id: string | null) => setState((s) => ({ ...s, activeId: id }));
  const setModelId = (id: string) => setState((s) => ({ ...s, modelId: id }));
  const [artifact, setArtifact] = useState<Artifact | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [editing, setEditing] = useState<Thread | null>(null);
  const [title, setTitle] = useState('');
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
  useEffect(() => {
    const keydown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (['k', 'b', 'n'].includes(e.key.toLowerCase())) {
        e.preventDefault();
        if (e.key.toLowerCase() === 'k') setPalette((v) => !v);
        if (e.key.toLowerCase() === 'b') toggle();
        if (e.key.toLowerCase() === 'n') newThread();
      }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [toggle, newThread]);
  const select = (id: string) => {
    setArtifact(null);
    setActiveId(id);
    setModelId(threads.find((t) => t.id === id)?.modelId ?? 'kavora');
    setDrawer(false);
  };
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
    />
  );
  const messages = state.conversations[activeId ?? ''] ?? [];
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
                onRevise={revise}
                onBranch={(id) => {
                  branch(id);
                  setArtifact(null);
                }}
              />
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
                    onClick={() => send(item.prompt, true)}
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
        />
      )}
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
