/**
 * The composer's plugin picker.
 *
 * A transient listing failure used to collapse into one permanent message,
 * even though `/plugins` showed the same account as connected. The picker now
 * retries once, tells an unauthenticated listing apart from a transient
 * failure, and names the connected providers when the listing succeeds.
 */
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginTurnPicker } from '@/components/plugins/PluginTurnPicker';
import type { PluginConnectionsSnapshot } from '@/features/plugins/ui/api';

vi.mock('@/features/plugins/ui/api', () => ({ loadPluginConnections: vi.fn() }));

import { loadPluginConnections } from '@/features/plugins/ui/api';

const connectedSnapshot: PluginConnectionsSnapshot = {
  ok: true,
  action: 'plugin.connections.list',
  readiness: {
    authConfigured: true,
    persistenceConfigured: true,
    encryptionConfigured: true,
    serverProvidersEnabled: true,
  },
  providers: [
    { id: 'github', displayName: 'GitHub', configured: true, defaultScopes: [], notes: '' },
  ],
  connections: [
    {
      id: 'connection-1',
      provider: 'github',
      status: 'connected',
      account: { id: 'gh-1', label: 'octo-dev', email: null, metadata: {} },
      scopes: ['repo'],
      expiresAt: null,
      canRefresh: true,
      requiresReauth: false,
      lastErrorCode: null,
      connectedAt: '2026-12-06T00:00:00.000Z',
      updatedAt: '2026-12-06T00:00:00.000Z',
    },
  ],
};

const emptySnapshot: PluginConnectionsSnapshot = { ...connectedSnapshot, connections: [] };

function apiError(status: number, message: string): Error {
  return Object.assign(new Error(message), { status, code: status === 401 ? 'UNAUTHENTICATED' : null });
}

beforeEach(() => {
  vi.mocked(loadPluginConnections).mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('PluginTurnPicker', () => {
  it('retries once after a transient failure and then names the connected provider', async () => {
    vi.mocked(loadPluginConnections)
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce(connectedSnapshot);

    render(<PluginTurnPicker />);

    expect(await screen.findByText('github — octo-dev')).toBeInTheDocument();
    expect(loadPluginConnections).toHaveBeenCalledTimes(2);
    expect(
      screen.queryByText(/Unable to check plugin connections/),
    ).not.toBeInTheDocument();
  });

  it('offers the sign-in path when the listing is rejected as unauthenticated', async () => {
    vi.mocked(loadPluginConnections).mockRejectedValue(apiError(401, 'Sign in to a verified account.'));

    render(<PluginTurnPicker />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Sign in to load your connected plugins for this turn.',
    );
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute(
      'href',
      '/sign-in?next=%2Fplugins',
    );
    // A 401 is an account state, not a transient error: no pointless retry.
    expect(loadPluginConnections).toHaveBeenCalledTimes(1);
  });

  it('keeps the honest fallback message when the retry also fails', async () => {
    vi.mocked(loadPluginConnections).mockRejectedValue(new Error('still failing'));

    render(<PluginTurnPicker />);

    expect(await screen.findByRole('status')).toHaveTextContent(
      'Unable to check plugin connections right now. Please try again or manage your plugins.',
    );
    // A failed status request is never reported as an empty list.
    expect(screen.queryByText('No plugins connected.')).not.toBeInTheDocument();
    expect(loadPluginConnections).toHaveBeenCalledTimes(2);
  });

  it('keeps saying so when no provider is connected', async () => {
    vi.mocked(loadPluginConnections).mockResolvedValue(emptySnapshot);

    render(<PluginTurnPicker />);

    expect(await screen.findByRole('status')).toHaveTextContent('No plugins connected.');
    expect(screen.getByRole('link', { name: 'Manage Plugins' })).toHaveAttribute('href', '/plugins');
  });

  it('aborts its in-flight listing when the picker unmounts', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(loadPluginConnections).mockImplementation(async (received?: AbortSignal) => {
      signal = received;
      return new Promise<PluginConnectionsSnapshot>(() => {});
    });

    const { unmount } = render(<PluginTurnPicker />);
    await waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
