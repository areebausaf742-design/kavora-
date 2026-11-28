import { Check, ChevronDown, PanelLeftOpen, Plus } from 'lucide-react';
import { Button, DropdownMenu, MenuItem, Tooltip } from '@/components/ui';
import { models } from '@/lib/mock-threads';
export function TopBar({
  collapsed,
  modelId,
  toggle,
  selectModel,
  newThread,
  search,
}: {
  collapsed: boolean;
  modelId: string;
  toggle: () => void;
  selectModel: (id: string) => void;
  newThread: () => void;
  search: () => void;
}) {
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
      <Button className="icon mobile-only" aria-label="New thread" onClick={newThread}>
        <Plus />
      </Button>
      <Button
        className="icon quiet desktop-only"
        aria-label="Open command palette"
        onClick={search}
      >
        <kbd>⌘K</kbd>
      </Button>
    </header>
  );
}
