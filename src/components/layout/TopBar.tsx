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
      className="topbar flex h-12 shrink-0 items-center justify-between gap-2 pt-[env(safe-area-inset-top)]"
      aria-label="Workspace controls"
    >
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
      {threadTitle && (
        <span
          className="topbar-title min-w-0 flex-1 truncate text-center text-sm font-medium text-[var(--text)]"
          data-testid="topbar-thread-title"
        >
          {threadTitle}
        </span>
      )}
      <div className="topbar-side">
        {messages.length > 0 && (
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
        )}
      </div>
    </header>
  );
}, areTopBarPropsEqual);
