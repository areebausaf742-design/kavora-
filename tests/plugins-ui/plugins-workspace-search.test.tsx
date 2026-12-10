import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PluginsWorkspace } from '@/components/plugins/PluginsWorkspace';
import { TooltipProvider } from '@/components/ui/tooltip';

/**
 * Plugins workspace navigation parity with /chat.
 *
 * The audit found the /plugins sidebar diverging from /chat: it was missing
 * the "Search chats" row entirely. The shared sidebar now renders the row on
 * both surfaces, and the row opens the same command palette instead of being
 * a dead control.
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
  it('renders the same Search chats row as /chat and opens the palette from it', async () => {
    render(
      <TooltipProvider>
        <PluginsWorkspace />
      </TooltipProvider>,
    );

    const nav = screen.getByRole('navigation', { name: 'Threads' });
    const search = within(nav).getByRole('button', { name: 'Search threads' });
    expect(search).toHaveTextContent('Search chats');

    // The rest of the navigation keeps working (asserted before the modal
    // palette opens, which aria-hides the shell behind it).
    expect(within(nav).getByRole('button', { name: 'New thread' })).toBeInTheDocument();
    expect(within(nav).getByRole('link', { name: 'Plugins' })).toHaveAttribute('href', '/plugins');
    expect(screen.getByTestId('marketplace')).toBeInTheDocument();

    fireEvent.click(search);
    expect(await screen.findByLabelText('Search threads and actions')).toBeInTheDocument();
  });

  it('keeps the chat-surface parity for the New chat row', () => {
    render(
      <TooltipProvider>
        <PluginsWorkspace />
      </TooltipProvider>,
    );
    const nav = screen.getByRole('navigation', { name: 'Threads' });
    expect(within(nav).getByRole('button', { name: 'New thread' })).toHaveTextContent('New chat');
  });
});
