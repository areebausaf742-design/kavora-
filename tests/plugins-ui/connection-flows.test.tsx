import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PluginsMarketplace } from '@/components/plugins/PluginsMarketplace';
import { PluginApiError } from '@/features/plugins/ui/api';

/**
 * Connection flow UX.
 *
 * - GitHub keeps the OAuth redirect it already had.
 * - Supabase asks for a Personal Access Token in an inline modal and never
 *   leaves the page.
 * - Vercel / Linear / Figma are visibly unavailable ("Coming soon") instead of
 *   rendering a Connect button that silently does nothing.
 * - Any failure raises a toast with the safe server message.
 */

const loadPluginConnections = vi.fn();
const beginPluginConnection = vi.fn();
const connectPluginWithToken = vi.fn();
const refreshPluginConnection = vi.fn();
const disconnectPluginConnection = vi.fn();
const toastError = vi.fn();
const toastSuccess = vi.fn();

vi.mock('@/features/plugins/ui/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/features/plugins/ui/api')>();
  return {
    ...actual,
    loadPluginConnections: (...args: unknown[]) => loadPluginConnections(...args),
    beginPluginConnection: (...args: unknown[]) => beginPluginConnection(...args),
    connectPluginWithToken: (...args: unknown[]) => connectPluginWithToken(...args),
    refreshPluginConnection: (...args: unknown[]) => refreshPluginConnection(...args),
    disconnectPluginConnection: (...args: unknown[]) => disconnectPluginConnection(...args),
  };
});

vi.mock('sonner', () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: (...args: unknown[]) => toastSuccess(...args),
  },
}));

const providerIds = ['github', 'supabase', 'vercel', 'linear', 'figma'] as const;
const names: Record<(typeof providerIds)[number], string> = {
  github: 'GitHub',
  supabase: 'Supabase',
  vercel: 'Vercel',
  linear: 'Linear',
  figma: 'Figma',
};

/**
 * Every provider that is not configured on this deployment collapses to
 * "Coming soon" in the marketplace: whichever reason the server gives, the UI
 * must never render an enabled button that cannot start a flow.
 */
function snapshot(
  options: {
    configured?: Partial<Record<(typeof providerIds)[number], boolean>>;
    unavailable?: Partial<Record<(typeof providerIds)[number], boolean>>;
  } = {},
) {
  const providers = providerIds.map((id) => {
    const configured = options.configured?.[id] ?? true;
    const unavailable = options.unavailable?.[id] ?? false;
    return {
      id,
      displayName: names[id],
      configured,
      implemented: !unavailable,
      connectionMode: (id === 'supabase' ? 'pat' : unavailable ? 'unavailable' : 'oauth') as
        'pat' | 'unavailable' | 'oauth',
      defaultScopes: [],
      notes: '',
    };
  });
  const connections: never[] = [];
  return buildSnapshot(providers, connections);
}

interface ProviderReadiness {
  id: (typeof providerIds)[number];
  displayName: string;
  configured: boolean;
  implemented: boolean;
  connectionMode: 'oauth' | 'pat' | 'unavailable';
  oauthConfigured?: boolean;
  defaultScopes: string[];
  notes: string;
}

function buildSnapshot(providers: ProviderReadiness[], connections: never[]) {
  return {
    ok: true as const,
    action: 'plugin.connections.list' as const,
    readiness: {
      authConfigured: true,
      persistenceConfigured: true,
      encryptionConfigured: true,
      serverProvidersEnabled: true,
    },
    providers,
    connections,
  };
}

function cardFor(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { name });
  const card = heading.closest('article');
  if (!card) throw new Error(`No card for ${name}`);
  return card as HTMLElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  loadPluginConnections.mockResolvedValue(snapshot());
  beginPluginConnection.mockResolvedValue(undefined);
  connectPluginWithToken.mockResolvedValue({
    id: 'connection-sb',
    provider: 'supabase',
    status: 'connected',
    account: { id: 'org-1', label: 'Acme Inc', email: null, metadata: {} },
    scopes: [],
    expiresAt: null,
    canRefresh: false,
    requiresReauth: false,
    lastErrorCode: null,
    connectedAt: '2026-12-08T00:00:00.000Z',
    updatedAt: '2026-12-08T00:00:00.000Z',
  });
});

describe('plugin connection flows', () => {
  it('starts a GitHub OAuth redirect from its Connect button', async () => {
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'GitHub' });

    fireEvent.click(within(cardFor('GitHub')).getByRole('button', { name: 'Connect' }));

    await waitFor(() => expect(beginPluginConnection).toHaveBeenCalledWith('github'));
  });

  it('asks for a Supabase access token in a modal and never redirects', async () => {
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'Supabase' });

    fireEvent.click(within(cardFor('Supabase')).getByRole('button', { name: /connect/i }));

    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText(/Supabase access token/i)).toBeInTheDocument();
    expect(beginPluginConnection).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText(/Supabase access token/i), {
      target: { value: 'sbp_abcdefghijklmnopqrstuvwxyz0123456789' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /save|connect/i }));

    await waitFor(() =>
      expect(connectPluginWithToken).toHaveBeenCalledWith(
        'supabase',
        'sbp_abcdefghijklmnopqrstuvwxyz0123456789',
      ),
    );
    expect(beginPluginConnection).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalled();
  });

  it('keeps the token out of the DOM after submission and reports a rejected token', async () => {
    connectPluginWithToken.mockRejectedValue(
      new PluginApiError('Supabase rejected the access token.', {
        status: 401,
        code: 'CONNECTION_REVOKED',
      }),
    );
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'Supabase' });

    fireEvent.click(within(cardFor('Supabase')).getByRole('button', { name: /connect/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Supabase access token/i), {
      target: { value: 'sbp_rejected_token_value_1234567890' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /save|connect/i }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining('Supabase rejected the access token.'),
      ),
    );
    expect(toastError.mock.calls.flat().join(' ')).not.toContain(
      'sbp_rejected_token_value_1234567890',
    );
    expect(document.body.textContent).not.toContain('sbp_rejected_token_value_1234567890');
  });

  it('does not submit an empty token', async () => {
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'Supabase' });

    fireEvent.click(within(cardFor('Supabase')).getByRole('button', { name: /connect/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /save|connect/i }));

    expect(connectPluginWithToken).not.toHaveBeenCalled();
    expect(within(dialog).getByText(/access token is required/i)).toBeInTheDocument();
  });

  it.each(['Vercel', 'Linear', 'Figma'])(
    'disables %s with a Coming soon tooltip when the deployment has no OAuth app',
    async (name) => {
      const id = name.toLowerCase() as (typeof providerIds)[number];
      loadPluginConnections.mockResolvedValue(snapshot({ configured: { [id]: false } }));
      render(<PluginsMarketplace />);
      await screen.findByRole('heading', { name });

      const button = await within(cardFor(name)).findByRole('button', { name: /coming soon/i });
      expect(button).toBeDisabled();
      // Explains itself without requiring a hover, and carries a tooltip.
      const setup = within(cardFor(name)).getByText(/not configured on this deployment/i);
      expect(setup.textContent).toMatch(/coming soon/i);
      expect(button).toHaveAttribute('title', expect.stringMatching(/coming soon/i));

      fireEvent.click(button);
      expect(beginPluginConnection).not.toHaveBeenCalled();
      expect(connectPluginWithToken).not.toHaveBeenCalled();
      expect(toastError).not.toHaveBeenCalled();
    },
  );

  it('disables an OAuth provider whose listing entry reports no credentials', async () => {
    loadPluginConnections.mockResolvedValue(snapshot({ configured: { linear: false } }));
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'Linear' });

    const linear = within(cardFor('Linear')).getByRole('button', { name: /coming soon/i });
    expect(linear).toBeDisabled();
    // A configured provider stays connectable.
    expect(within(cardFor('GitHub')).getByRole('button', { name: /connect/i })).toBeEnabled();
    expect(beginPluginConnection).not.toHaveBeenCalled();
  });

  it('keeps every Connect action enabled when all providers are configured', async () => {
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'GitHub' });

    for (const name of ['GitHub', 'Supabase', 'Vercel', 'Linear', 'Figma']) {
      expect(within(cardFor(name)).getByRole('button', { name: /connect/i })).toBeEnabled();
    }
  });

  it('reports PAT storage failures as a toast and allows retrying', async () => {
    connectPluginWithToken.mockRejectedValue(
      new PluginApiError('Secure credential encryption is not configured on this deployment.', {
        status: 503,
        code: 'ENCRYPTION_UNAVAILABLE',
      }),
    );
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'Supabase' });

    fireEvent.click(within(cardFor('Supabase')).getByRole('button', { name: /connect/i }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText(/Supabase access token/i), {
      target: { value: 'sbp_abcdefghijklmnopqrstuvwxyz0123456789' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /save|connect/i }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining('Secure credential encryption is not configured'),
      ),
    );
    // The modal stays open so the user can retry without retyping context.
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getAllByText(/not configured on this deployment/i).length).toBeGreaterThan(0);
  });

  it('raises a toast when a connect attempt fails on the server', async () => {
    beginPluginConnection.mockRejectedValue(
      new PluginApiError('OAuth credentials for github are not configured on this deployment.', {
        status: 503,
        code: 'PROVIDER_NOT_CONFIGURED',
      }),
    );
    render(<PluginsMarketplace />);
    await screen.findByRole('heading', { name: 'GitHub' });

    fireEvent.click(within(cardFor('GitHub')).getByRole('button', { name: 'Connect' }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        expect.stringContaining('OAuth credentials for github are not configured'),
      ),
    );
    // The persistent banner still reports the failure.
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'OAuth credentials for github are not configured',
    );
  });
});
