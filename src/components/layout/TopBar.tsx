import { memo } from 'react';
import { Check, ChevronDown, PanelLeftOpen, Search } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, Tooltip } from '@/components/ui';
import { models } from '@/lib/mock-threads';
import type { Message } from '@/types/workspace';

type TopBarProps = {
  collapsed: boolean;
  modelId: string;
  toggle: () => void;
  selectModel: (id: string) => void;
  threadTitle?: string;
  messages?: Message[];
  openSearch?: () => void;
};

function areTopBarPropsEqual(prev: TopBarProps, next: TopBarProps): boolean {
  return (
    prev.collapsed === next.collapsed &&
    prev.modelId === next.modelId &&
    prev.threadTitle === next.threadTitle &&
    prev.toggle === next.toggle &&
    prev.selectModel === next.selectModel &&
    prev.openSearch === next.openSearch
  );
}

export const TopBar = memo(function TopBar({
  collapsed,
  modelId,
  toggle,
  selectModel,
  threadTitle,
  openSearch,
}: TopBarProps) {
  return (
    <header
      className="topbar kv-topbar flex min-w-0 shrink-0 items-center justify-between gap-2 bg-[var(--bg)] px-3 pt-[env(safe-area-inset-top)]"
      aria-label="Workspace controls"
    >
      <div className="topbar-side flex shrink-0 items-center gap-1.5">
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
          className="topbar-title min-w-0 flex-1 truncate text-center text-sm font-medium text-[var(--text-muted)]"
          data-testid="topbar-thread-title"
        >
          {threadTitle}
        </span>
      )}
      <div className="topbar-side topbar-actions flex shrink-0 items-center justify-end">
        {openSearch && (
          <Button
            className="kv-command-trigger"
            aria-label="Open quick search"
            aria-keyshortcuts="Meta+K Control+K"
            onClick={openSearch}
          >
            <Search aria-hidden="true" />
            <span className="kv-command-label">Quick search</span>
            <kbd className="kv-key-hint" aria-hidden="true">
              ⌘K
            </kbd>
          </Button>
        )}
      </div>
    </header>
  );
}, areTopBarPropsEqual);
