import { memo } from 'react';
import { Check, ChevronDown, Download, PanelLeftOpen } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, Tooltip } from '@/components/ui';
import type { ExportFormat } from '@/lib/session-io';
import { models } from '@/lib/mock-threads';
import type { Message } from '@/types/workspace';

type TopBarProps = {
  collapsed: boolean;
  modelId: string;
  toggle: () => void;
  selectModel: (id: string) => void;
  threadTitle?: string;
  messages: Message[];
  onExport: (format: ExportFormat) => void;
  onImport: () => void;
};

function areTopBarPropsEqual(prev: TopBarProps, next: TopBarProps): boolean {
  return (
    prev.collapsed === next.collapsed &&
    prev.modelId === next.modelId &&
    prev.threadTitle === next.threadTitle &&
    prev.toggle === next.toggle &&
    prev.selectModel === next.selectModel &&
    prev.onExport === next.onExport &&
    prev.onImport === next.onImport &&
    (prev.messages.length > 0) === (next.messages.length > 0)
  );
}

export const TopBar = memo(function TopBar({
  collapsed,
  modelId,
  toggle,
  selectModel,
  threadTitle,
  messages,
  onExport,
  onImport,
}: TopBarProps) {
  return (
    <header
      className="topbar kv-topbar flex h-12 shrink-0 items-center justify-between gap-2 bg-[var(--bg)] px-3 pt-[env(safe-area-inset-top)]"
      aria-label="Workspace controls"
    >
      <div className="topbar-side flex items-center gap-1.5">
        <Tooltip label="Toggle sidebar · ⌘B">
          <Button
            className={`icon kv-icon-button ${collapsed ? '' : 'kv-mobile-only'}`}
            aria-label="Open sidebar"
            onClick={toggle}
          >
            <PanelLeftOpen className="h-4 w-4 shrink-0" aria-hidden="true" />
          </Button>
        </Tooltip>
        <DropdownMenu
          trigger={
            <Button className="action kv-model-picker flex items-center" aria-label="Select model">
              <span className="truncate">{models.find((m) => m.id === modelId)?.name}</span>
              <ChevronDown className="kv-model-chevron h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            </Button>
          }
        >
          {models.map((m) => (
            <MenuItem key={m.id} onSelect={() => selectModel(m.id)}>
              <span className="kv-model-option">
                <span className="kv-model-name">{m.name}</span>
                <small>{m.description}</small>
              </span>
              {m.id === modelId && (
                <Check className="kv-model-check h-4 w-4 shrink-0" aria-label="Selected" />
              )}
            </MenuItem>
          ))}
        </DropdownMenu>
      </div>
      {threadTitle && (
        <span
          className="topbar-title min-w-0 flex-1 truncate text-center text-sm font-medium text-[var(--text)]"
          data-testid="topbar-thread-title"
        >
          {threadTitle}
        </span>
      )}
      <div className="topbar-side flex items-center justify-end gap-1.5">
        {messages.length > 0 && (
          <DropdownMenu
            trigger={
              <Button className="icon kv-icon-button" aria-label="Export thread">
                <Download className="h-4 w-4 shrink-0" aria-hidden="true" />
              </Button>
            }
          >
            <MenuItem onSelect={() => onExport('markdown')}>Export as Markdown (.md)</MenuItem>
            <MenuItem onSelect={() => onExport('json')}>Export as JSON (.json)</MenuItem>
            <MenuItem onSelect={onImport}>Import JSON Session</MenuItem>
          </DropdownMenu>
        )}
      </div>
    </header>
  );
}, areTopBarPropsEqual);
