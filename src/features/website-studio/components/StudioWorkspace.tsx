'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  Code2,
  Download,
  Eye,
  History,
  LoaderCircle,
  Monitor,
  MoreHorizontal,
  MousePointer2,
  Pencil,
  PlayCircle,
  Redo2,
  Share2,
  Smartphone,
  MessageSquare,
  Tablet,
  TerminalSquare,
  Undo2,
} from 'lucide-react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { downloadStudioHtml } from '../io';
import { studioProjectKind } from '../model';
import { syncStudioFileToRuntime } from '../webcontainer-runtime';
import { useWebsiteStudio, type StudioProjectTemplate } from '../use-website-studio';
import type { StudioDevice, StudioMode, StudioSelection } from '../types';
import { StudioAssistant } from './StudioAssistant';
import { StudioCodeEditor } from './StudioCodeEditor';
import {
  StudioHistoryDialog,
  StudioProjectDialog,
  StudioShareDialog,
} from './StudioDialogs';
import { StudioExplorer } from './StudioExplorer';
import { StudioInspector } from './StudioInspector';
import { StudioPreview } from './StudioPreview';
import { StudioTerminal } from './StudioTerminal';

type DialogName = 'history' | 'share' | 'new' | 'rename' | null;
type MobilePanel = 'preview' | 'chat' | 'code';
type LeftTab = 'assistant' | 'files';

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, value));
}

function PanelResizer({
  side,
  value,
  onChange,
}: {
  side: 'left' | 'right';
  value: number;
  onChange: (value: number) => void;
}) {
  const drag = useRef<{ pointerId: number; startX: number; startValue: number } | null>(null);
  const maximum = side === 'left' ? 480 : 420;
  const update = (clientX: number) => {
    if (!drag.current) return;
    const delta = side === 'left' ? clientX - drag.current.startX : drag.current.startX - clientX;
    onChange(clamp(drag.current.startValue + delta, 220, maximum));
  };
  return (
    <div
      className={`studio-panel-resizer studio-resizer-${side}`}
      role="separator"
      aria-label={`Resize ${side} panel`}
      aria-orientation="vertical"
      aria-valuemin={220}
      aria-valuemax={maximum}
      aria-valuenow={value}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        drag.current = { pointerId: event.pointerId, startX: event.clientX, startValue: value };
        event.currentTarget.setPointerCapture?.(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (drag.current?.pointerId === event.pointerId) update(event.clientX);
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={(event) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const direction = event.key === 'ArrowLeft' ? -1 : 1;
        onChange(clamp(value + direction * (side === 'left' ? 16 : -16), 220, maximum));
      }}
    />
  );
}

function IconButton({
  label,
  children,
  onClick,
  disabled = false,
  pressed,
}: {
  label: string;
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  pressed?: boolean;
}) {
  return (
    <button
      type="button"
      className="studio-icon-button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
    >
      {children}
    </button>
  );
}

export function StudioWorkspace({ nonce }: { nonce?: string }) {
  const store = useWebsiteStudio();
  const { redo, undo } = store;
  const [mode, setMode] = useState<StudioMode>('preview');
  const [device, setDevice] = useState<StudioDevice>('desktop');
  const [mobilePanel, setMobilePanel] = useState<MobilePanel>('preview');
  const [leftTab, setLeftTab] = useState<LeftTab>('assistant');
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [leftWidth, setLeftWidth] = useState(320);
  const [rightWidth, setRightWidth] = useState(300);
  const [selection, setSelection] = useState<StudioSelection | null>(null);
  const [activeFile, setActiveFile] = useState('index.html');
  // Off by default: the standard preview keeps the existing strict contract
  // (no project scripts, empty sandbox). One click opts into the interactive
  // runtime; visual editing and every other path stay unchanged. To-Do
  // template projects default to interactive (the host storage bridge
  // persists their tasks); an explicit per-project choice always wins.
  const [interactiveChoice, setInteractiveChoice] = useState<{
    projectId: string;
    value: boolean;
  } | null>(null);
  const interactive =
    interactiveChoice && interactiveChoice.projectId === store.project.id
      ? interactiveChoice.value
      : studioProjectKind(store.project) === 'todo';
  const [assistantPrompt, setAssistantPrompt] = useState('');
  const [dialog, setDialog] = useState<DialogName>(null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  // Dev-server URL tagged with its project: switching projects can never
  // show another project's server by accident.
  const [serverState, setServerState] = useState<{ projectId: string; url: string | null }>({
    projectId: '',
    url: null,
  });
  const serverUrl = serverState.projectId === store.project.id ? serverState.url : null;
  const handleServerUrlChange = (url: string | null) =>
    setServerState({ projectId: store.project.id, url });
  const syncedFilesRef = useRef<Map<string, string>>(new Map());
  const syncedProjectRef = useRef<string | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))
      )
        return;
      if (event.key === 'Escape') setSelection(null);
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [redo, undo]);

  // Keep the WebContainer filesystem in sync with every edit — code editor,
  // file explorer, and AI commits all flow through the same project state.
  // No-ops until the runtime is booted and this project is mounted.
  useEffect(() => {
    if (!store.ready) return;
    const current = store.project;
    if (syncedProjectRef.current !== current.id) {
      syncedProjectRef.current = current.id;
      syncedFilesRef.current = new Map(current.files.map((file) => [file.path, file.content]));
      return;
    }
    const previous = syncedFilesRef.current;
    const next = new Map<string, string>();
    for (const file of current.files) {
      next.set(file.path, file.content);
      if (previous.get(file.path) !== file.content) {
        void syncStudioFileToRuntime(current.id, file.path, file.content);
      }
    }
    for (const path of previous.keys()) {
      if (!next.has(path)) void syncStudioFileToRuntime(current.id, path, null);
    }
    syncedFilesRef.current = next;
  }, [store.ready, store.project]);

  const changeMode = (next: StudioMode) => {
    setMode(next);
    if (next === 'visual') setRightOpen(true);
    setMobilePanel(next === 'code' ? 'code' : 'preview');
  };

  const chooseMobilePanel = (next: MobilePanel) => {
    setMobilePanel(next);
    if (next === 'code') setMode('code');
    if (next === 'preview') setMode('preview');
    if (next === 'chat') setLeftOpen(true);
  };

  const selectProject = (projectId: string) => {
    store.switchProject(projectId);
    setSelection(null);
    setActiveFile('index.html');
    setMode('preview');
    setMobilePanel('preview');
  };

  const createProject = (name: string, template?: StudioProjectTemplate): boolean => {
    const id = store.createProject(name, template ?? 'blank');
    if (!id) return false;
    setSelection(null);
    setActiveFile('index.html');
    setMode('preview');
    setMobilePanel('preview');
    if (template === 'todo') {
      toast.success(
        'Tasks app created. Its preview runs with scripts on; tasks persist across refreshes.',
      );
    } else if (template === 'dev') {
      setTerminalOpen(true);
      toast.success(
        'Dev project created. Boot the terminal, install dependencies, then start the dev server.',
      );
    } else {
      toast.success('Website created in this browser.');
    }
    return true;
  };

  const renameProject = (name: string): boolean => {
    if (!name.trim()) return false;
    store.renameProject(name);
    toast.success('Project name updated.');
    return true;
  };

  const restoreVersion = (id: string) => {
    if (!store.restoreVersion(id)) {
      toast.error('That version is no longer available.');
      return;
    }
    setSelection(null);
    setDialog(null);
    toast.success('Version restored. Undo is available.');
  };

  const exportHtml = () => {
    try {
      downloadStudioHtml(store.project);
      toast.success('Self-contained HTML downloaded.');
    } catch (cause) {
      toast.error(
        cause instanceof Error ? cause.message : 'The HTML download could not be started.',
      );
    }
  };

  const askAI = (selected: StudioSelection) => {
    setAssistantPrompt(
      `Improve the selected <${selected.tag}> element (${selected.id}). Preserve its content and make a focused visual improvement.`,
    );
    setLeftOpen(true);
    setLeftTab('assistant');
    setMobilePanel('chat');
  };

  const editSelectionCode = () => {
    if (!selection) return;
    setActiveFile(selection.filePath);
    changeMode('code');
  };

  const updateFile = (path: string, content: string): boolean => {
    const updated = store.updateFile(path, content);
    if (updated && path === 'index.html') setSelection(null);
    return updated;
  };

  const saveText = (id: string, text: string): boolean => {
    const updated = store.updateText(id, text);
    if (updated && selection?.id === id) setSelection({ ...selection, text });
    return updated;
  };

  const saveStyles = (id: string, styles: Partial<StudioSelection['styles']>): boolean => {
    const updated = store.updateStyles(id, styles);
    if (updated && selection?.id === id)
      setSelection({ ...selection, styles: { ...selection.styles, ...styles } });
    return updated;
  };

  if (!store.ready) {
    return (
      <div className="studio-workspace studio-loading" role="status">
        <LoaderCircle className="studio-spin" aria-hidden="true" />
        <span>Opening Website Studio…</span>
      </div>
    );
  }

  const project = store.project;
  const renderInspector = (idPrefix: string) => (
    <StudioInspector
      idPrefix={idPrefix}
      selection={selection}
      onTextSave={saveText}
      onStylesSave={saveStyles}
      onAskAI={askAI}
      onEditCode={editSelectionCode}
      onClose={() => {
        setRightOpen(false);
        setSelection(null);
      }}
    />
  );

  return (
    <div className="studio-workspace" data-mode={mode} data-mobile-panel={mobilePanel}>
      <header className="studio-topbar">
        <div className="studio-brand-group">
          <Link href="/" className="studio-brand" aria-label="Kavora home">
            <span>Kavora</span>
            <strong>Website Studio</strong>
          </Link>
        </div>
        <div className="studio-project-controls">
          <select
            aria-label="Current project"
            value={project.id}
            onChange={(event) => selectProject(event.target.value)}
          >
            {store.library.projects.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.name}
              </option>
            ))}
          </select>
        </div>
        <div className="studio-mode-switch" role="group" aria-label="Editor mode">
          {(
            [
              { id: 'preview', label: 'Preview', icon: <Eye aria-hidden="true" /> },
              { id: 'visual', label: 'Visual Edit', icon: <MousePointer2 aria-hidden="true" /> },
              { id: 'code', label: 'Code', icon: <Code2 aria-hidden="true" /> },
            ] as const
          ).map((item) => (
            <button
              type="button"
              key={item.id}
              className={mode === item.id ? 'is-active' : ''}
              aria-pressed={mode === item.id}
              onClick={() => changeMode(item.id)}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <div className="studio-topbar-actions">
          <span className={`studio-save-status studio-save-${store.saveStatus}`} role="status">
            <span className="studio-status-dot" aria-hidden="true" />
            {store.saveStatus === 'saved'
              ? 'Saved locally'
              : store.saveStatus === 'saving'
                ? 'Saving…'
                : 'Save failed'}
          </span>
          <IconButton label="Undo" disabled={!store.canUndo} onClick={store.undo}>
            <Undo2 aria-hidden="true" />
          </IconButton>
          <IconButton label="Redo" disabled={!store.canRedo} onClick={store.redo}>
            <Redo2 aria-hidden="true" />
          </IconButton>
          <button type="button" className="studio-action-button" aria-label="Share" onClick={() => setDialog('share')}>
            <Share2 aria-hidden="true" /><span>Share</span>
          </button>
          <DropdownMenu>
            <DropdownMenuTrigger className="studio-icon-button" aria-label="Project actions" title="Project actions">
              <MoreHorizontal aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="studio-project-menu">
              <DropdownMenuItem onClick={() => setDialog('new')}>New project</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog('rename')}><Pencil aria-hidden="true" /> Rename project</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={exportHtml}><Download aria-hidden="true" /> Export HTML</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setDialog('history')}><History aria-hidden="true" /> Version history</DropdownMenuItem>
              <DropdownMenuItem onClick={() => setTerminalOpen((value) => !value)}>
                <TerminalSquare aria-hidden="true" /> {terminalOpen ? 'Close terminal' : 'Open terminal'}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="studio-desktop-only" onClick={() => setLeftOpen((value) => !value)}>
                {leftOpen ? 'Hide assistant panel' : 'Show assistant panel'}
              </DropdownMenuItem>
              <DropdownMenuItem className="studio-desktop-only" onClick={() => {
                if (mode !== 'visual') changeMode('visual');
                setRightOpen(mode !== 'visual' || !rightOpen);
              }}>
                {mode === 'visual' && rightOpen ? 'Hide inspector' : 'Show inspector'}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      <div className="studio-body">
        <aside
          className="studio-left-panel"
          data-open={leftOpen}
          style={{ width: leftWidth }}
          aria-label="AI assistant and project files"
        >
          <div className="studio-left-tabs" role="tablist" aria-label="Studio panels" onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            const next: LeftTab = event.key === 'Home' ? 'assistant' : event.key === 'End' ? 'files' : leftTab === 'assistant' ? 'files' : 'assistant';
            setLeftTab(next);
            event.currentTarget.querySelector<HTMLButtonElement>(next === 'assistant' ? '#studio-tab-assistant' : '#studio-tab-files')?.focus();
          }}>
            <button
              type="button"
              role="tab"
              id="studio-tab-assistant"
              aria-controls="studio-panel-assistant"
              tabIndex={leftTab === 'assistant' ? 0 : -1}
              aria-selected={leftTab === 'assistant'}
              className={leftTab === 'assistant' ? 'is-active' : ''}
              onClick={() => setLeftTab('assistant')}
            >
              <MessageSquare aria-hidden="true" /> Assistant
            </button>
            <button
              type="button"
              role="tab"
              id="studio-tab-files"
              aria-controls="studio-panel-files"
              tabIndex={leftTab === 'files' ? 0 : -1}
              aria-selected={leftTab === 'files'}
              className={leftTab === 'files' ? 'is-active' : ''}
              onClick={() => setLeftTab('files')}
            >
              <Code2 aria-hidden="true" /> Files
            </button>
          </div>
          <div className="studio-left-content" role="tabpanel" id="studio-panel-assistant" aria-labelledby="studio-tab-assistant" hidden={leftTab !== 'assistant'}>
<StudioAssistant
                key={project.id}
                project={project}
                selection={selection}
                activeFile={activeFile}
                prompt={assistantPrompt}
                onPromptChange={setAssistantPrompt}
                onCommit={(next, label) => {
                  store.commitProject(next, label);
                  setSelection(null);
                }}
              />
          </div>
          <div className="studio-left-content studio-files-panel" role="tabpanel" id="studio-panel-files" aria-labelledby="studio-tab-files" hidden={leftTab !== 'files'}>
            <StudioExplorer
                project={project}
                activeFile={activeFile}
                onSelectFile={(path) => {
                  setActiveFile(path);
                  changeMode('code');
                }}
                onAddFile={store.addFile}
                onRenameFile={store.renameFile}
                onDeleteFile={store.deleteFile}
              />
          </div>
        </aside>
        {leftOpen && <PanelResizer side="left" value={leftWidth} onChange={setLeftWidth} />}

        <main className="studio-center">
          {mode === 'code' ? (
            <StudioCodeEditor project={project} activeFile={activeFile} onFileChange={updateFile} />
          ) : (
            <>
              <div className="studio-canvas-toolbar">
                <div className="studio-device-switch" role="group" aria-label="Preview viewport">
                  {(
                    [
                      { id: 'desktop', label: 'Desktop', icon: <Monitor aria-hidden="true" /> },
                      { id: 'tablet', label: 'Tablet', icon: <Tablet aria-hidden="true" /> },
                      { id: 'mobile', label: 'Mobile', icon: <Smartphone aria-hidden="true" /> },
                    ] as const
                  ).map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      className={device === item.id ? 'is-active' : ''}
                      aria-pressed={device === item.id}
                      onClick={() => setDevice(item.id)}
                    >
                      {item.icon}
                      <span>{item.label}</span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className={`studio-text-button studio-interactive-toggle ${interactive ? 'is-active' : ''}`}
                  aria-pressed={interactive}
                  onClick={() =>
                    setInteractiveChoice({ projectId: project.id, value: !interactive })
                  }
                  title="Run the project's JavaScript in the sandboxed preview; network access stays blocked"
                >
                  <PlayCircle aria-hidden="true" />
                  {interactive ? 'Scripts on' : 'Scripts off'}
                </button>
                <button
                  type="button"
                  className={`studio-text-button studio-visual-toggle ${mode === 'visual' ? 'is-active' : ''}`}
                  onClick={() => changeMode(mode === 'visual' ? 'preview' : 'visual')}
                >
                  <MousePointer2 aria-hidden="true" />
                  {mode === 'visual' ? 'Done editing' : 'Visual edit'}
                </button>
              </div>
              <div className="studio-preview-workspace">
                <StudioPreview
                  project={project}
                  device={device}
                  editing={mode === 'visual'}
                  interactive={interactive}
                  selectedId={selection?.id}
                  onSelect={(next) => { setSelection(next); setRightOpen(true); }}
                  nonce={nonce}
                  serverUrl={serverUrl}
                />
              </div>
              <footer className="studio-preview-footer">
                <span>
                  {mode === 'visual'
                    ? 'Click an element to inspect and edit'
                    : serverUrl
                      ? 'Live WebContainer dev server'
                    : interactive
                      ? 'Sandboxed interactive preview · project scripts run, network blocked, tasks persist via host bridge'
                      : 'Sandboxed preview · no storage or project scripts'}
                </span>
              </footer>
            </>
          )}
          {terminalOpen && (
            <StudioTerminal
              key={project.id}
              project={project}
              onServerUrlChange={handleServerUrlChange}
              onClose={() => setTerminalOpen(false)}
            />
          )}
        </main>

        {mode === 'visual' && rightOpen && <PanelResizer side="right" value={rightWidth} onChange={setRightWidth} />}
        {mode === 'visual' && rightOpen && (
          <div className="studio-right-panel" style={{ width: rightWidth }}>
            {renderInspector('studio-desktop')}
          </div>
        )}
      </div>

      {mode === 'visual' && selection && (
        <div className="studio-mobile-inspector">{renderInspector('studio-mobile')}</div>
      )}
      <nav className="studio-mobile-nav" aria-label="Studio mobile navigation">
        <button
          type="button"
          className={mobilePanel === 'preview' ? 'is-active' : ''}
          aria-pressed={mobilePanel === 'preview'}
          onClick={() => chooseMobilePanel('preview')}
        >
          <Eye aria-hidden="true" />
          <span>Preview</span>
        </button>
        <button
          type="button"
          className={mobilePanel === 'chat' ? 'is-active' : ''}
          aria-pressed={mobilePanel === 'chat'}
          onClick={() => chooseMobilePanel('chat')}
        >
          <MessageSquare aria-hidden="true" />
          <span>Chat</span>
        </button>
        <button
          type="button"
          className={mobilePanel === 'code' ? 'is-active' : ''}
          aria-pressed={mobilePanel === 'code'}
          onClick={() => chooseMobilePanel('code')}
        >
          <Code2 aria-hidden="true" />
          <span>Code</span>
        </button>
      </nav>

      <StudioHistoryDialog
        open={dialog === 'history'}
        onOpenChange={(open) => setDialog(open ? 'history' : null)}
        versions={store.versions}
        onRestore={restoreVersion}
      />
      <StudioShareDialog
        open={dialog === 'share'}
        onOpenChange={(open) => setDialog(open ? 'share' : null)}
        project={project}
      />
      <StudioProjectDialog
        open={dialog === 'new' || dialog === 'rename'}
        onOpenChange={(open) => setDialog(open ? (dialog === 'new' ? 'new' : 'rename') : null)}
        mode={dialog === 'new' ? 'new' : 'rename'}
        project={project}
        onSubmit={dialog === 'new' ? createProject : renameProject}
      />
    </div>
  );
}
