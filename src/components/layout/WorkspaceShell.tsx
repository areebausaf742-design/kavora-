'use client';
import { useCallback, useEffect, useState } from 'react';
import { Toaster, toast } from 'sonner';
import { Button, Dialog, Input } from '@/components/ui';
import { initialThreads, models } from '@/lib/mock-threads';
import type { Thread } from '@/types/workspace';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { CommandPalette } from './CommandPalette';
import { OfflineBanner } from './OfflineBanner';
export function WorkspaceShell() {
  const [threads, setThreads] = useState(initialThreads);
  const [activeId, setActiveId] = useState<string | null>('1');
  const [modelId, setModelId] = useState('pro');
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [palette, setPalette] = useState(false);
  const [editing, setEditing] = useState<Thread | null>(null);
  const [title, setTitle] = useState('');
  const toggle = useCallback(() => {
    if (window.matchMedia('(max-width: 767px)').matches) setDrawer((v) => !v);
    else setCollapsed((v) => !v);
  }, []);
  const newThread = useCallback(() => {
    const id = crypto.randomUUID();
    setThreads((ts) => [
      {
        id,
        title: 'Untitled thread',
        group: 'Today',
        modelId,
        updatedAt: new Date().toISOString(),
      },
      ...ts,
    ]);
    setActiveId(id);
    setDrawer(false);
  }, [modelId]);
  const setTheme = (theme: string) => {
    document.documentElement.dataset.theme = theme;
  };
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
        setThreads((ts) => ts.filter((t) => t.id !== id));
        if (activeId === id) setActiveId(null);
        toast.success('Thread deleted');
      }}
      reset={() => {
        setThreads(initialThreads);
        setActiveId('1');
        setModelId('pro');
        toast.success('Demo threads reset');
      }}
      setTheme={setTheme}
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
          selectModel={(id) => {
            setModelId(id);
            setThreads((ts) => ts.map((t) => (t.id === activeId ? { ...t, modelId: id } : t)));
          }}
          newThread={newThread}
          search={() => setPalette(true)}
        />
        <main className="main-stage">
          <div>
            <div className="stage-label">YOUR WORKSPACE</div>
            <h1 className="stage-title">
              {threads.find((t) => t.id === activeId)?.title ?? 'Start a new thread'}
            </h1>
            <span className="badge">
              {models.find((m) => m.id === modelId)?.name} ·{' '}
              {models.find((m) => m.id === modelId)?.badge}
            </span>
          </div>
        </main>
      </div>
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
      <Toaster />
    </div>
  );
}
