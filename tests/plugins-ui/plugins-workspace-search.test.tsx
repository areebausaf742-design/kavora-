import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PluginsWorkspace } from '@/components/plugins/PluginsWorkspace';
import { TooltipProvider } from '@/components/ui/tooltip';

/**
 * Plugins workspace navigation.
 *
 * The Plugins surface renders the shared sidebar without a chat list, so the
 * "Search chats" row must be absent instead of being rendered with a no-op
 * handler that silently does nothing when clicked.
 */

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/plugins',
}));

vi.mock('@/features/settings/use-theme-preference', () => ({
  useThemePreference: () => ({ setThemePreference: vi.fn() }),
}));

vi.mock('@/components/plugins/PluginsMarketplace', () => ({
  PluginsMarketplace: () => <div data-testid="marketplace">marketplace</div>,
}));

describe('Plugins workspace sidebar', () => {
  it('does not render a dead "Search chats" control on the Plugins page', () => {
    render(
      <TooltipProvider>
        <PluginsWorkspace />
      </TooltipProvider>,
    );

    const nav = screen.getByRole('navigation', { name: 'Threads' });
    expect(within(nav).queryByRole('button', { name: 'Search threads' })).not.toBeInTheDocument();
    expect(within(nav).queryByText('Search chats')).not.toBeInTheDocument();
    // The rest of the navigation keeps working.
    expect(within(nav).getByRole('button', { name: 'New thread' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Plugins' })).toHaveAttribute('href', '/plugins');
    expect(screen.getByTestId('marketplace')).toBeInTheDocument();
  });
});
