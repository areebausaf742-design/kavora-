import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsMarketplace } from '@/components/plugins/PluginsMarketplace';
import { PluginApiError } from '@/features/plugins/ui/api';

/**
 * Plugins marketplace account surface.
 *
 * A guest is never shown a retry-only dead end: a 401/403 becomes a sign-in
 * call to action, while deployment problems (503) stay a retry. A signed-in
 * account sees which account owns the connections. The server still verifies
 * every request; this UI never infers identity from the cookie.
 */

const loadPluginConnections = vi.fn();

vi.mock('@/features/plugins/ui/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/plugins/ui/api')>();
  return {
    ...actual,
    loadPluginConnections: (...args: unknown[]) => loadPluginConnections(...args),
  };
});

const snapshot = {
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
  })),
  connections: [],
};

const UNAUTHENTICATED_MESSAGE =
  'A verified account is required to manage plugin connections. Anonymous guest sessions cannot store third-party credentials.';

function seedSession(): void {
  localStorage.setItem(
    'sb-testref-auth-token',
    JSON.stringify({
      access_token: 'verified-access-jwt',
      refresh_token: 'verified-refresh-token',
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: { id: 'user-a', email: 'alice@example.com', user_metadata: {} },
    }),
  );
}

describe('Plugins marketplace verified-account surface', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://testref.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'public-anon-key');
    loadPluginConnections.mockResolvedValue(snapshot);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it('offers a sign-in path (not just retry) when the guest request is rejected', async () => {
    loadPluginConnections.mockRejectedValue(
      new PluginApiError(UNAUTHENTICATED_MESSAGE, { status: 401, code: 'UNAUTHENTICATED' }),
    );

    render(<PluginsMarketplace />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load connection status');
    expect(alert).toHaveTextContent('verified account is required');
    expect(screen.getByRole('link', { name: /Sign in to a verified account/i })).toHaveAttribute(
      'href',
      '/sign-in?next=%2Fplugins',
    );
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    for (const button of screen.getAllByRole('button', { name: 'Connect' })) {
      expect(button).toBeDisabled();
    }
  });

  it('asks an expired session to sign in again with a safe redirect', async () => {
    localStorage.setItem(
      'sb-testref-auth-token',
      JSON.stringify({
        access_token: 'expired-jwt',
        refresh_token: 'dead-refresh',
        expires_at: Math.floor(Date.now() / 1000) - 120,
        user: { id: 'user-a', email: 'alice@example.com' },
      }),
    );
    loadPluginConnections.mockRejectedValue(
      new PluginApiError(UNAUTHENTICATED_MESSAGE, { status: 401, code: 'UNAUTHENTICATED' }),
    );

    render(<PluginsMarketplace />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('session expired');
    expect(screen.getByRole('link', { name: 'Sign in again' })).toHaveAttribute(
      'href',
      '/sign-in?next=%2Fplugins',
    );
    expect(alert.textContent).not.toContain('expired-jwt');
  });

  it('keeps a retry (not a sign-in CTA) for unconfigured auth deployments', async () => {
    loadPluginConnections.mockRejectedValue(
      new PluginApiError('Account verification is not configured on this deployment.', {
        status: 503,
        code: 'AUTH_UNAVAILABLE',
      }),
    );

    render(<PluginsMarketplace />);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('not configured on this deployment');
    expect(screen.queryByRole('link', { name: /Sign in/i })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('shows the verified account once connection status loads', async () => {
    seedSession();

    render(<PluginsMarketplace />);

    expect(await screen.findByText('alice@example.com')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Account settings' })).toHaveAttribute(
      'href',
      '/settings/profile',
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText('Not connected')).toHaveLength(5));
  });

  it('does not invent an account banner for guests', async () => {
    render(<PluginsMarketplace />);

    await screen.findByRole('heading', { name: 'GitHub' });
    expect(screen.queryByText(/Signed in as/)).not.toBeInTheDocument();
  });
});
