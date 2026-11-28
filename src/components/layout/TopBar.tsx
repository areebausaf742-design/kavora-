import Link from 'next/link';
import { Check, ChevronDown, Download, PanelLeftOpen, Plus } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, Tooltip } from '@/components/ui';
import type { ExportFormat } from '@/lib/session-io';
import { models } from '@/lib/mock-threads';
import { estimateMessagesTokens, formatTelemetryLabel } from '@/lib/token-estimator';
import type { Message, StreamTelemetry } from '@/types/workspace';

function formatLatency(latencyMs: number): string {
  if (latencyMs < 1000) return `${Math.round(latencyMs)} ms`;
  return `${(latencyMs / 1000).toFixed(1)} s`;
}

export function TopBar({
  collapsed,
  modelId,
  toggle,
  selectModel,
  newThread,
  search,
  messages,
  telemetry,
  onExport,
  onImport,
}: {
  collapsed: boolean;
  modelId: string;
  toggle: () => void;
  selectModel: (id: string) => void;
  newThread: () => void;
  search: () => void;
  messages: Message[];
  telemetry: StreamTelemetry | null;
  onExport: (format: ExportFormat) => void;
  onImport: () => void;
}) {
  const contextTokens = estimateMessagesTokens(messages);
  return (
    <header className="topbar" aria-label="Workspace controls">
      <div className="topbar-side">
        <Tooltip label="Toggle sidebar · ⌘B">
          <Button
            className={`icon ${collapsed ? '' : 'mobile-only'}`}
            aria-label="Open sidebar"
            onClick={toggle}
          >
            <PanelLeftOpen />
          </Button>
        </Tooltip>
        <DropdownMenu
          trigger={
            <Button className="action" aria-label="Select model">
              {models.find((m) => m.id === modelId)?.name}
              <ChevronDown />
            </Button>
          }
        >
          {models.map((m) => (
            <MenuItem key={m.id} onSelect={() => selectModel(m.id)}>
              <span>
                {m.name}
                <small>{m.description}</small>
              </span>
              {m.id === modelId && <Check aria-label="Selected" />}
            </MenuItem>
          ))}
        </DropdownMenu>
      </div>
      <nav aria-label="Studio shortcuts" className="hidden md:flex items-center gap-1.5">
        <span className="inline-flex items-center gap-2 rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-text">
          <span aria-hidden="true" className="size-2 rounded-full bg-accent" />
          ReAct Tools + Hybrid RAG
        </span>
        {[
          { label: 'BYOK Providers', href: '/providers' },
          { label: 'Deep Research', href: '/research' },
          { label: 'Model Arena', href: '/compare' },
          { label: 'DAG Workflows', href: '/workflows' },
        ].map((studio) => (
          <Link
            key={studio.href}
            href={studio.href}
            className="rounded-full border border-border bg-surface px-2.5 py-1 text-xs text-text-muted no-underline transition-colors hover:bg-elevated hover:text-text"
          >
            {studio.label}
          </Link>
        ))}
      </nav>
      <div className="topbar-telemetry" aria-label="Context token telemetry">
        <span className="token-telemetry">{formatTelemetryLabel(contextTokens)}</span>
        {telemetry && (
          <span className="latency-chip" aria-label="Last response telemetry">
            {telemetry.mode === 'live' ? 'live' : 'local'} · {formatLatency(telemetry.latencyMs)}
          </span>
        )}
      </div>
      <div className="topbar-side">
        <DropdownMenu
          trigger={
            <Button className="icon" aria-label="Export thread">
              <Download />
            </Button>
          }
        >
          <MenuItem onSelect={() => onExport('markdown')}>Export as Markdown (.md)</MenuItem>
          <MenuItem onSelect={() => onExport('json')}>Export as JSON (.json)</MenuItem>
          <MenuItem onSelect={onImport}>Import JSON Session</MenuItem>
        </DropdownMenu>
        <Button
          className="icon quiet desktop-only"
          aria-label="Open command palette"
          onClick={search}
        >
          <kbd>⌘K</kbd>
        </Button>
        <Button className="icon mobile-only" aria-label="New thread" onClick={newThread}>
          <Plus />
        </Button>
      </div>
    </header>
  );
}
