import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsMarketplace } from '@/components/plugins/PluginsMarketplace';
import { PluginApiError } from '@/features/plugins/ui/api';

/**
 * Plugins marketplace account surface.
 *
 * A guest is never shown a failure state: the documented 401 becomes a clean
 * "Sign in to connect plugins and unlock your workspace." banner with a real
 * sign-in path, never the generic "Could not load connection status" error or
 * a dead "Status unavailable" card. Only genuine deployment problems (503 or
 * a statusless failure) keep the retry notice. A signed-in account sees which
 * account owns the connections. The server still verifies every request; this
 * UI never infers identity from the cookie.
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

  it('shows a friendly sign-in banner to a guest instead of a failure state', async () => {
    loadPluginConnections.mockRejectedValue(
      new PluginApiError(UNAUTHENTICATED_MESSAGE, { status: 401, code: 'UNAUTHENTICATED' }),
    );

    render(<PluginsMarketplace />);

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('Sign in to connect plugins and unlock your workspace.');
    // Expected auth flows never render as a crash-looking failure.
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Could not load connection status')).not.toBeInTheDocument();
    expect(screen.queryByText('Status unavailable')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();

    // A real path forward: the banner CTA plus one per provider card.
    const signInLinks = screen.getAllByRole('link', { name: 'Sign in' });
    expect(signInLinks).toHaveLength(6);
    for (const link of signInLinks) {
      expect(link).toHaveAttribute('href', '/sign-in?next=%2Fplugins');
    }
    expect(screen.getAllByText('Sign in to connect')).toHaveLength(5);
    expect(screen.queryByRole('button', { name: 'Connect' })).not.toBeInTheDocument();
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

    const banner = await screen.findByRole('status');
    expect(banner).toHaveTextContent('session expired');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const signInAgain = screen.getAllByRole('link', { name: 'Sign in again' });
    expect(signInAgain[0]).toHaveAttribute('href', '/sign-in?next=%2Fplugins');
    expect(banner.textContent).not.toContain('expired-jwt');
    expect(document.body.textContent).not.toContain('expired-jwt');
  });

  it('never renders a guest dead end even when the server rejects with 403', async () => {
    loadPluginConnections.mockRejectedValue(
      new PluginApiError('Not permitted.', { status: 403, code: 'FORBIDDEN' }),
    );

    render(<PluginsMarketplace />);

    expect(await screen.findByRole('status')).toHaveTextContent('cannot manage plugin connections');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Status unavailable')).not.toBeInTheDocument();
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
