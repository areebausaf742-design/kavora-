'use client';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { KeyboardEvent } from 'react';
import Markdown, { type Components } from 'react-markdown';
import { Code, Download, Eye, X } from 'lucide-react';
import { Button, Dialog } from '@/components/ui';
import type { Artifact } from '@/types/workspace';
import { CodeBlock } from './CodeBlock';

type WorkbenchTab = 'code' | 'preview';

const subscribeViewport = (notify: () => void) => {
  window.addEventListener('resize', notify);
  return () => window.removeEventListener('resize', notify);
};
const mobileSnapshot = () => window.innerWidth < 768;

const PREVIEWABLE = new Set(['html', 'htm', 'svg', 'markdown', 'md', 'mermaid']);

function isPreviewableLanguage(language?: string): boolean {
  return PREVIEWABLE.has((language || 'text').toLowerCase());
}

function defaultTabForArtifact(artifact: Artifact): WorkbenchTab {
  return isPreviewableLanguage(artifact.language) ? 'preview' : 'code';
}

const EXTENSION_BY_LANGUAGE: Record<string, string> = {
  html: 'html',
  htm: 'html',
  svg: 'svg',
  markdown: 'md',
  md: 'md',
  mermaid: 'mmd',
  ts: 'ts',
  typescript: 'ts',
  tsx: 'tsx',
  js: 'js',
  javascript: 'js',
  jsx: 'jsx',
  py: 'py',
  python: 'py',
  json: 'json',
  css: 'css',
  txt: 'txt',
  text: 'txt',
};

const MIME_BY_LANGUAGE: Record<string, string> = {
  html: 'text/html;charset=utf-8',
  htm: 'text/html;charset=utf-8',
  svg: 'image/svg+xml;charset=utf-8',
  markdown: 'text/markdown;charset=utf-8',
  md: 'text/markdown;charset=utf-8',
  mermaid: 'text/plain;charset=utf-8',
  ts: 'text/typescript;charset=utf-8',
  typescript: 'text/typescript;charset=utf-8',
  tsx: 'text/tsx;charset=utf-8',
  js: 'text/javascript;charset=utf-8',
  javascript: 'text/javascript;charset=utf-8',
  jsx: 'text/jsx;charset=utf-8',
  py: 'text/x-python;charset=utf-8',
  python: 'text/x-python;charset=utf-8',
  json: 'application/json;charset=utf-8',
  css: 'text/css;charset=utf-8',
};

const previewComponents: Components = {
  table: (props) => {
    const { node, ...rest } = props;
    void node;
    return (
      <div className="kavora-table-wrap kv-msg-table-wrap">
        <table {...rest} />
      </div>
    );
  },
  a: (props) => {
    const { node, ...rest } = props;
    void node;
    const href = typeof rest.href === 'string' ? rest.href : '';
    const external = /^https?:\/\//i.test(href);
    return external ? <a {...rest} target="_blank" rel="noopener noreferrer" /> : <a {...rest} />;
  },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function previewDocument(language: string, code: string): string {
  if (language === 'svg') {
    // Center the graphic inside the sandboxed frame without touching colors.
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0;display:grid;place-items:center}</style></head><body>${code}</body></html>`;
  }
  if (language === 'mermaid') {
    return `<!doctype html><html><head><meta charset="utf-8"><style>html,body{height:100%;margin:0;padding:4%;box-sizing:border-box;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;display:grid;place-items:center;overflow:auto}pre.mermaid{margin:0;white-space:pre-wrap;line-height:1.5}</style></head><body><pre class="mermaid">${escapeHtml(code)}</pre></body></html>`;
  }
  return code;
}

function downloadArtifact(artifact: Artifact) {
  const language = (artifact.language || 'text').toLowerCase();
  const extension = EXTENSION_BY_LANGUAGE[language] ?? 'txt';
  const base =
    artifact.title
      .trim()
      .replace(/[^\w.-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'artifact';
  const fileName = base.includes('.') ? base : `${base}.${extension}`;
  const blob = new Blob([artifact.code], {
    type: MIME_BY_LANGUAGE[language] ?? 'text/plain;charset=utf-8',
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export function WorkbenchPanel({ artifact, onClose }: { artifact: Artifact; onClose: () => void }) {
  const mobile = useSyncExternalStore(subscribeViewport, mobileSnapshot, () => false);
  const close = useRef<HTMLButtonElement>(null);
  const codeTab = useRef<HTMLButtonElement>(null);
  const previewTab = useRef<HTMLButtonElement>(null);
  const [tab, setTab] = useState<WorkbenchTab>(() => defaultTabForArtifact(artifact));
  const [lastArtifactId, setLastArtifactId] = useState(artifact.id);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    return () => previous?.focus();
  }, []);
  if (lastArtifactId !== artifact.id) {
    // Default previewable artifacts to Preview; non-rendered code artifacts open on Code.
    setLastArtifactId(artifact.id);
    setTab(defaultTabForArtifact(artifact));
  }
  const language = (artifact.language || 'text').toLowerCase();
  const previewable = isPreviewableLanguage(language);
  const preview =
    language === 'markdown' || language === 'md' ? (
      <div className="editorial-prose kv-msg-prose workbench-preview-prose flex-1 min-h-0 h-full w-full overflow-y-auto">
        <Markdown components={previewComponents}>{artifact.code}</Markdown>
      </div>
    ) : (
      <iframe
        title={artifact.title}
        sandbox="allow-scripts"
        srcDoc={previewDocument(language, artifact.code)}
        className="flex-1 min-h-0 h-full w-full rounded-lg border border-border bg-elevated"
      />
    );

  // Roving tabindex: one tab stop for the whole tablist, ←/→ move between tabs.
  function handleTabKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    const next: WorkbenchTab = tab === 'code' ? 'preview' : 'code';
    if (next === 'preview' && !previewable) return;
    setTab(next);
    (next === 'code' ? codeTab : previewTab).current?.focus();
  }

  const panel = (
    <aside
      className="workbench kv-wb-panel flex flex-col min-h-0 h-full shrink-0"
      aria-label="Artifact Panel"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <header
        className="workbench-header kv-wb-header shrink-0"
        style={mobile ? { height: 'auto', alignItems: 'stretch', flexDirection: 'column', padding: 'var(--s3) var(--s4)' } : undefined}
      >
        <div className="kv-wb-toolbar">
          <h2 className="kv-wb-title min-w-0 break-words text-sm font-medium">{artifact.title}</h2>
          <div className="workbench-actions kv-wb-actions">
            <div
              className="workbench-tabs kv-wb-tabs"
              role="tablist"
              aria-label="Artifact view"
              onKeyDown={handleTabKeyDown}
            >
              <button
                type="button"
                role="tab"
                id="workbench-tab-code"
                ref={codeTab}
                tabIndex={tab === 'code' ? 0 : -1}
                aria-selected={tab === 'code'}
                aria-controls="workbench-panel-code"
                className="workbench-tab kv-wb-tab"
                onClick={() => setTab('code')}
              >
                <Code aria-hidden="true" />
                Code
              </button>
              <button
                type="button"
                role="tab"
                id="workbench-tab-preview"
                ref={previewTab}
                tabIndex={tab === 'preview' ? 0 : -1}
                aria-selected={tab === 'preview'}
                aria-controls="workbench-panel-preview"
                className="workbench-tab kv-wb-tab"
                disabled={!previewable}
                title={previewable ? 'Preview artifact' : 'Preview is available for HTML, SVG, Markdown and Mermaid'}
                onClick={() => setTab('preview')}
              >
                <Eye aria-hidden="true" />
                Preview
              </button>
            </div>
            <span className="kv-wb-divider" aria-hidden="true" />
            <div role="group" aria-label="Artifact actions" className="flex items-center gap-1">
              <Button
                className="icon min-h-11 min-w-11 kv-wb-action"
                aria-label="Download artifact"
                title="Download this artifact"
                onClick={() => downloadArtifact(artifact)}
              >
                <Download />
              </Button>
              <Button
                ref={close}
                className="icon min-h-11 min-w-11 kv-wb-action"
                aria-label="Close Artifact Panel"
                title="Close panel and return to the conversation"
                onClick={onClose}
              >
                <X />
              </Button>
            </div>
          </div>
        </div>
      </header>
      <div className="workbench-content flex flex-1 flex-col min-h-0 min-w-0 overflow-auto overflow-x-auto">
        {tab === 'code' || !previewable ? (
          <div
            role="tabpanel"
            id="workbench-panel-code"
            aria-labelledby="workbench-tab-code"
            className="flex-1 min-h-0"
          >
            <CodeBlock artifact={artifact} />
          </div>
        ) : (
          <div
            role="tabpanel"
            id="workbench-panel-preview"
            aria-labelledby="workbench-tab-preview"
            className="flex flex-1 flex-col min-h-0 h-full w-full"
          >
            {preview}
          </div>
        )}
      </div>
    </aside>
  );
  return mobile ? (
    <Dialog
      drawer
      contentClassName="artifact-dialog w-full max-w-full"
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title="Artifact Panel"
    >
      {panel}
    </Dialog>
  ) : (
    panel
  );
}
