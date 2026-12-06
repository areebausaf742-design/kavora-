import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Sidebar } from '@/components/layout/Sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';

const props = {
  threads: [],
  activeId: null,
  toggle: vi.fn(),
  newThread: vi.fn(),
  search: vi.fn(),
  select: vi.fn(),
  pin: vi.fn(),
  rename: vi.fn(),
  remove: vi.fn(),
  setTheme: vi.fn(),
  openSettings: vi.fn(),
  openShortcuts: vi.fn(),
};

describe('sidebar Plugins navigation', () => {
  it('keeps Plugins in the primary navigation when expanded', () => {
    render(<TooltipProvider><Sidebar {...props} /></TooltipProvider>);

    const link = screen.getByRole('link', { name: 'Plugins' });
    expect(link).toHaveAttribute('href', '/plugins');
    expect(screen.getByRole('button', { name: 'New thread' })).toBeInTheDocument();
  });

  it('keeps an accessible Plugins link in the collapsed rail', () => {
    render(<TooltipProvider><Sidebar {...props} collapsed /></TooltipProvider>);

    expect(screen.getByRole('link', { name: 'Plugins' })).toHaveAttribute('href', '/plugins');
  });
});
