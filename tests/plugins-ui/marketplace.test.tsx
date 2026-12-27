import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsMarketplace } from '@/components/plugins/PluginsMarketplace';
import { PluginTurnPicker } from '@/components/plugins/PluginTurnPicker';
import { ComposerDock } from '@/components/chat/ComposerDock';
import {
  beginPluginConnection,
  disconnectPluginConnection,
  loadPluginConnections,
  refreshPluginConnection,
  type PluginConnectionsSnapshot,
} from '@/features/plugins/ui/api';

const readySnapshot = {
  ok: true as const,
  action: 'plugin.connections.list' as const,
  readiness: {
    authConfigured: true,
    persistenceConfigured: true,
    encryptionConfigured: true,
    serverProvidersEnabled: true,
  },
  providers: ['github', 'supabase', 'vercel', 'linear', 'figma'].map((id) => ({
    id,
    displayName: id,
    configured: true,
    defaultScopes: [],
    notes: '',
  })) as PluginConnectionsSnapshot['providers'],
  connections: [],
};

vi.mock('@/features/plugins/ui/api', () => ({
  beginPluginConnection: vi.fn(),
  disconnectPluginConnection: vi.fn(),
  loadPluginConnections: vi.fn(),
  refreshPluginConnection: vi.fn(),
}));

describe('Plugins marketplace', () => {
  beforeEach(() => {
    vi.mocked(loadPluginConnections).mockResolvedValue(readySnapshot);
    vi.mocked(beginPluginConnection).mockRejectedValue(
      new Error('Connecting providers is unavailable.'),
    );
    vi.mocked(disconnectPluginConnection).mockResolvedValue(undefined);
    vi.mocked(refreshPluginConnection).mockResolvedValue({
      id: 'connection-1',
      provider: 'github',
      status: 'connected',
      account: { id: 'gh-user', label: 'octo-dev', email: null, metadata: {} },
      scopes: ['repo'],
      expiresAt: null,
      canRefresh: true,
      requiresReauth: false,
      lastErrorCode: null,
      connectedAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
    });
  });

  it('shows honest per-provider state and never implies an unconnected account is connected', async () => {
    render(<PluginsMarketplace />);

    // The page heading renders while the listing is still loading; the
    // provider cards replace the skeletons only once it resolves. Wait for a
    // card first so the synchronous assertions below cannot race the load.
    expect(await screen.findByRole('heading', { name: 'GitHub' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Plugins' })).toBeInTheDocument();
    for (const provider of ['GitHub', 'Supabase', 'Vercel', 'Linear', 'Figma']) {
      expect(screen.getByRole('heading', { name: provider })).toBeInTheDocument();
    }
    expect(screen.getAllByText('Not connected')).toHaveLength(5);
    expect(screen.queryByText('Connected')).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: 'Connect' })) {
      expect(button).toBeEnabled();
    }
  });

  it('explains deployment setup and blocks OAuth start when provider credentials are missing', async () => {
    vi.mocked(loadPluginConnections).mockResolvedValue({
      ...readySnapshot,
      providers: readySnapshot.providers.map((provider) => ({
        ...provider,
        configured: provider.id !== 'github',
      })),
    });
    render(<PluginsMarketplace />);

    expect(
      await screen.findByText(
        /OAuth credentials for GitHub are not configured on this deployment/i,
      ),
    ).toBeInTheDocument();
    // A provider without credentials is disabled and labelled honestly, so a
    // click can never silently do nothing.
    const githubCard = screen.getByRole('heading', { name: 'GitHub' }).closest('article')!;
    const action = within(githubCard).getByRole('button', { name: /coming soon/i });
    expect(action).toBeDisabled();
    expect(beginPluginConnection).not.toHaveBeenCalled();
  });

  it('refreshes and safely disconnects an established provider account', async () => {
    vi.mocked(loadPluginConnections).mockResolvedValue({
      ...readySnapshot,
      connections: [
        {
          id: 'connection-1',
          provider: 'github',
          status: 'connected',
          account: { id: 'gh-user', label: 'octo-dev', email: null, metadata: {} },
          scopes: ['repo'],
          expiresAt: null,
          canRefresh: true,
          requiresReauth: false,
          lastErrorCode: null,
          connectedAt: '2026-12-06T00:00:00.000Z',
          updatedAt: '2026-12-06T00:00:00.000Z',
        },
      ],
    });
    render(<PluginsMarketplace />);

    expect(await screen.findByText('octo-dev')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByRole('status')).toHaveTextContent('GitHub connection refreshed.');
    expect(refreshPluginConnection).toHaveBeenCalledWith('github', 'connection-1');

    fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    expect(disconnectPluginConnection).toHaveBeenCalledWith('github', 'connection-1');
    await waitFor(() => expect(screen.getAllByText('Not connected')).toHaveLength(5));
  });

  it('reports connection status errors with a retry action', async () => {
    vi.mocked(loadPluginConnections).mockRejectedValue(new Error('Sign in to a verified account.'));
    render(<PluginsMarketplace />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load connection status');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: 'Connect' })) {
      expect(button).toBeDisabled();
    }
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

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Connecting providers is unavailable.',
    );
    expect(beginPluginConnection).toHaveBeenCalledWith('github');
  });

  it('does not expose unknown accounts as selectable turn plugins', async () => {
    render(<PluginTurnPicker />);

    expect(await screen.findByRole('status')).toHaveTextContent('No plugins connected.');
    expect(screen.getByRole('link', { name: 'Manage Plugins' })).toHaveAttribute(
      'href',
      '/plugins',
    );
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
  });

  it('shows connected plugins as a compact name, logo, and check-mark list', async () => {
    const connection = await vi.mocked(refreshPluginConnection)('github', 'connection-1');
    vi.mocked(loadPluginConnections).mockResolvedValue({
      ...readySnapshot,
      connections: [connection],
    });
    render(<PluginTurnPicker />);

    expect(await screen.findByText('GitHub')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Connected plugins' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Connected' })).toBeInTheDocument();
    const connectedRow = screen.getByRole('listitem');
    expect(connectedRow.querySelectorAll('svg')).toHaveLength(2);
    expect(screen.queryByText('octo-dev')).not.toBeInTheDocument();
    expect(screen.queryByText('Plugin selection for this turn is not available yet.')).not.toBeInTheDocument();
    expect(screen.queryByText(/Selecting a plugin never changes/)).not.toBeInTheDocument();
    expect(screen.queryByText('No plugins connected.')).not.toBeInTheDocument();
  });

  it('distinguishes a failed status request from an empty list', async () => {
    vi.mocked(loadPluginConnections).mockRejectedValue(new Error('Network error'));
    render(<PluginTurnPicker />);

    expect(await screen.findByText(/Unable to check plugin connections/)).toBeInTheDocument();
    expect(screen.queryByText('No plugins connected.')).not.toBeInTheDocument();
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

    expect(
      await screen.findByRole('heading', { name: 'Connected plugins' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage Plugins' })).toHaveAttribute(
      'href',
      '/plugins',
    );
  });
});
