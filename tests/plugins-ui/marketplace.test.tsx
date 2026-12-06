import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsMarketplace } from '@/components/plugins/PluginsMarketplace';
import { PluginTurnPicker } from '@/components/plugins/PluginTurnPicker';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { beginPluginConnection, loadPluginConnections } from '@/features/plugins/ui/api';

vi.mock('@/features/plugins/ui/api', () => ({
  beginPluginConnection: vi.fn(),
  loadPluginConnections: vi.fn(),
}));

describe('Plugins marketplace', () => {
  beforeEach(() => {
    vi.mocked(loadPluginConnections).mockRejectedValue(
      new Error('Provider connection service is unavailable.'),
    );
    vi.mocked(beginPluginConnection).mockRejectedValue(
      new Error('Connecting providers is unavailable.'),
    );
  });

  it('lists the provider catalog without implying any provider is connected', async () => {
    render(<PluginsMarketplace />);

    expect(await screen.findByRole('heading', { name: 'Plugins' })).toBeInTheDocument();
    expect(await screen.findByRole('status')).toHaveTextContent('Connection status unavailable');
    for (const provider of ['GitHub', 'Supabase', 'Vercel', 'Linear', 'Figma']) {
      expect(screen.getByRole('heading', { name: provider })).toBeInTheDocument();
    }
    expect(screen.getAllByText('Status unavailable')).toHaveLength(5);
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
  });

  it('filters providers by search and reports an accessible empty state', async () => {
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'GitHub' });

    fireEvent.change(screen.getByRole('searchbox', { name: 'Search plugins' }), {
      target: { value: 'no matching provider' },
    });

    expect(screen.getByText('No plugins found')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(screen.getByRole('heading', { name: 'GitHub' })).toBeInTheDocument();
  });

  it('shows connection errors rather than simulating a successful connection', async () => {
    render(<PluginsMarketplace />);
    const connectActions = await screen.findAllByRole('button', { name: 'Connect' });
    fireEvent.click(connectActions[0]);

    expect(await screen.findByRole('alert')).toHaveTextContent('Connecting providers is unavailable.');
    expect(beginPluginConnection).toHaveBeenCalledWith('github');
  });

  it('does not expose unknown accounts as selectable turn plugins', async () => {
    render(<PluginTurnPicker />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'No plugin has been selected for this turn.',
    );
    expect(screen.getByRole('link', { name: 'Manage Plugins' })).toHaveAttribute('href', '/plugins');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('opens the plugin picker from the existing Plus menu', async () => {
    render(
      <ComposerDock
        streaming={false}
        onSend={vi.fn(() => true)}
        onStop={vi.fn()}
        extended={false}
        onExtendedChange={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Plugins' }));

    expect(await screen.findByRole('heading', { name: 'Plugins for this turn' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage Plugins' })).toHaveAttribute('href', '/plugins');
  });
});
