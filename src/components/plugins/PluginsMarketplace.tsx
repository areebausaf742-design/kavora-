'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, LoaderCircle, LogIn, Lock, RefreshCw, Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { ProviderMark, type ProviderKey } from './ProviderMark';
import { AccessTokenDialog } from './AccessTokenDialog';
import {
  beginPluginConnection,
  connectPluginWithToken,
  disconnectPluginConnection,
  loadPluginConnections,
  refreshPluginConnection,
  type PluginConnection,
  type PluginConnectionsSnapshot,
  type PluginConnectionMode,
  type PluginProviderId,
} from '@/features/plugins/ui/api';
import { describePluginError } from '@/features/plugins/ui/errors';
import { readSessionStatus, useSessionSnapshot } from '@/features/auth/use-session';

const providers: Array<{
  key: ProviderKey;
  name: string;
  category: 'Development' | 'Data' | 'Productivity' | 'Design';
  description: string;
  permissions: string;
}> = [
  {
    key: 'github',
    name: 'GitHub',
    category: 'Development',
    description: 'Bring repositories, issues, and pull requests into your workflow.',
    permissions: 'Repository and issue access is shown for review during provider authorization.',
  },
  {
    key: 'supabase',
    name: 'Supabase',
    category: 'Data',
    description: 'Work with your Supabase projects and understand your data stack.',
    permissions: 'Project access and any requested capabilities are shown before authorization.',
  },
  {
    key: 'vercel',
    name: 'Vercel',
    category: 'Development',
    description: 'Keep deployments and projects close to the conversations that shape them.',
    permissions: 'Project and deployment access is shown for review during provider authorization.',
  },
  {
    key: 'linear',
    name: 'Linear',
    category: 'Productivity',
    description: 'Bring issues and project context into planning and follow-up.',
    permissions: 'Workspace and issue access is shown for review during provider authorization.',
  },
  {
    key: 'figma',
    name: 'Figma',
    category: 'Design',
    description: 'Connect design files and bring product decisions into context.',
    permissions: 'File access and any requested capabilities are shown before authorization.',
  },
];

const categories = ['All', 'Development', 'Data', 'Productivity', 'Design'] as const;

function statusLabel(connection?: PluginConnection): string {
  if (!connection) return 'Not connected';
  switch (connection.status) {
    case 'connected':
      return 'Connected';
    case 'expired':
      return 'Expired';
    case 'needs_reauth':
      return 'Reconnect required';
    case 'revoked':
      return 'Access revoked';
    case 'disconnected':
      return 'Disconnected';
    case 'error':
      return 'Needs attention';
  }
}

const COMING_SOON = 'Coming soon';

const SIGN_IN_HREF = '/sign-in?next=%2Fplugins';

/**
 * Why connection status could not be loaded for an expected auth reason.
 *
 * - `guest`     — no stored session; the 401 is the documented guest answer.
 * - `expired`   — a stored session the server no longer accepts.
 * - `forbidden` — a verified account without plugin access (403).
 *
 * None of these are deployment failures, so none of them may render as a
 * generic "Could not load connection status" error.
 */
type AuthIssue = 'guest' | 'expired' | 'forbidden';

const AUTH_COPY: Record<
  AuthIssue,
  { title: string; detail: string; action: string; status: string }
> = {
  guest: {
    title: 'Sign in to connect plugins and unlock your workspace.',
    detail: 'Plugins connect to your verified Kavora account, so credentials stay private to you.',
    action: 'Sign in',
    status: 'Sign in to connect',
  },
  expired: {
    title: 'Your session expired. Sign in again to manage plugins.',
    detail: 'Nothing was changed — your connections come back once you sign in again.',
    action: 'Sign in again',
    status: 'Sign in again',
  },
  forbidden: {
    title: 'This account cannot manage plugin connections.',
    detail: 'Sign in with an account that has access to plugins.',
    action: 'Sign in',
    status: 'Not available for this account',
  },
};

/** Classify an auth rejection using the session stored right now. */
function classifyAuthIssue(status: number): AuthIssue {
  if (status === 403) return 'forbidden';
  // A 401 while a session is stored means the server no longer accepts it.
  return readSessionStatus() === 'none' ? 'guest' : 'expired';
}

/** Token metadata for the providers that connect with a pasted token. */
const tokenProviders: Partial<
  Record<PluginProviderId, { tokenLabel: string; helpUrl: string; descriptions: string }>
> = {
  supabase: {
    tokenLabel: 'Supabase Access Token',
    helpUrl: 'https://supabase.com/dashboard/account/tokens',
    descriptions:
      'Supabase connects with a personal access token, not an OAuth redirect. Kavora verifies the token once and stores it encrypted.',
  },
};

/**
 * How this provider can be connected right now.
 *
 * The server reports the authoritative mode; when an older payload omits it we
 * fall back to "configured means OAuth" so the UI never regresses into showing
 * a dead button for a provider the server cannot start.
 */
function connectionMode(
  snapshot: PluginConnectionsSnapshot | null,
  provider: PluginProviderId,
): PluginConnectionMode {
  const readiness = snapshot?.providers.find((item) => item.id === provider);
  if (!readiness) return 'oauth';
  // An adapter the server marks as not implemented can never be started.
  if (readiness.implemented === false) return 'unavailable';
  const mode = readiness.connectionMode ?? 'oauth';
  // An OAuth provider without client credentials on this deployment cannot
  // complete a redirect, so a click would silently do nothing.
  if (mode === 'oauth') {
    // `oauthConfigured` is authoritative and explicit; `configured` is the
    // legacy signal. A PAT provider must never be disabled by either.
    const oauthConfigured = readiness.oauthConfigured ?? readiness.configured;
    if (oauthConfigured === false) return 'unavailable';
  }
  return mode;
}

/** Why the card's action is disabled, or null when it can be used. */
function readinessMessage(
  snapshot: PluginConnectionsSnapshot | null,
  provider: PluginProviderId,
): string | null {
  if (!snapshot) return null;
  const readiness = snapshot.providers.find((item) => item.id === provider);
  const label = readiness?.displayName ?? provider;
  if (!snapshot.readiness.authConfigured)
    return 'Account verification is not configured on this deployment.';
  if (!snapshot.readiness.serverProvidersEnabled)
    return 'Provider connections are disabled by the workspace administrator.';
  if (readiness?.implemented === false) return `${COMING_SOON} — ${label} is not available yet.`;
  if (connectionMode(snapshot, provider) === 'unavailable')
    return `${COMING_SOON} — OAuth credentials for ${label} are not configured on this deployment.`;
  if (!snapshot.readiness.persistenceConfigured)
    return 'Secure connection storage is not configured on this deployment.';
  if (!snapshot.readiness.encryptionConfigured)
    return 'Secure credential encryption is not configured on this deployment.';
  return null;
}

export function PluginsMarketplace() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof categories)[number]>('All');
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<PluginConnectionsSnapshot | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  // Expected auth outcomes (guest / expired / no access) are not errors: they
  // get their own friendly banner and never the generic failure notice.
  const [authIssue, setAuthIssue] = useState<AuthIssue | null>(null);
  // UI-only view of the stored session; the server re-verifies every request.
  const session = useSessionSnapshot();
  const sessionStatus = session.status;
  const accountEmail = session.email;
  const [actionError, setActionError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busyProvider, setBusyProvider] = useState<PluginProviderId | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);
  // Provider whose inline access-token form is open (null when closed).
  const [tokenProvider, setTokenProvider] = useState<PluginProviderId | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [tooltip, setTooltip] = useState<{ provider: PluginProviderId; text: string } | null>(null);

  async function reloadConnections(signal?: AbortSignal) {
    if (!signal?.aborted) {
      setLoading(true);
      setApiError(null);
      setAuthIssue(null);
    }
    try {
      setSnapshot(await loadPluginConnections(signal));
    } catch (error) {
      if (signal?.aborted) return;
      // 401 (guest / expired) and 403 (not permitted) are account problems,
      // not deployment problems. A guest is an expected visitor, so they get a
      // clean sign-in banner; only genuine failures reach the error notice.
      const status = (error as { status?: unknown } | null)?.status;
      if (status === 401 || status === 403) {
        // The stored session is read at this moment: a status captured at
        // render time is stale (and 'none' during hydration) right when the
        // guest-vs-expired distinction needs to be right.
        setAuthIssue(classifyAuthIssue(status));
        setApiError(null);
      } else {
        setAuthIssue(null);
        setApiError(error instanceof Error ? error.message : 'Connection status is unavailable.');
      }
      setSnapshot(null);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    const task = window.setTimeout(() => {
      if (controller.signal.aborted) return;
      void reloadConnections(controller.signal);
      const params = new URLSearchParams(window.location.search);
      if (params.get('plugin_oauth') === 'connected') {
        const providerName = providers.find(
          (provider) => provider.key === params.get('provider'),
        )?.name;
        setSuccess(`${providerName ?? 'Provider'} connected successfully.`);
        params.delete('plugin_oauth');
        params.delete('provider');
        params.delete('connectionId');
        const suffix = params.size ? `?${params.toString()}` : '';
        window.history.replaceState(
          window.history.state,
          '',
          `${window.location.pathname}${suffix}${window.location.hash}`,
        );
      } else if (params.get('plugin_oauth') === 'error') {
        const message = describePluginError(
          { code: params.get('error') ?? '' },
          'Provider authorization did not complete. You can try connecting again.',
        );
        setActionError(message);
        toast.error(message);
        params.delete('plugin_oauth');
        params.delete('provider');
        params.delete('error');
        const suffix = params.size ? `?${params.toString()}` : '';
        window.history.replaceState(
          window.history.state,
          '',
          `${window.location.pathname}${suffix}${window.location.hash}`,
        );
      }
    }, 0);
    return () => {
      window.clearTimeout(task);
      controller.abort();
    };
  }, []);

  const results = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase();
    return providers.filter((provider) => {
      const matchesCategory = category === 'All' || provider.category === category;
      const matchesSearch =
        !normalized ||
        `${provider.name} ${provider.description} ${provider.category}`
          .toLocaleLowerCase()
          .includes(normalized);
      return matchesCategory && matchesSearch;
    });
  }, [category, query]);

  /**
   * Report a connection failure twice on purpose: a toast for immediate
   * feedback at the point of click, and the persistent banner so the reason is
   * still visible after the toast disappears.
   */
  function reportFailure(error: unknown, fallback: string) {
    const message = describePluginError(error, fallback);
    setActionError(message);
    toast.error(message);
  }

  function providerName(provider: PluginProviderId): string {
    return providers.find((item) => item.key === provider)?.name ?? provider;
  }

  async function connect(provider: PluginProviderId) {
    setActionError(null);
    setTooltip(null);

    // Auth issues turn the card action into a sign-in link; a programmatic
    // click must not fire a request the server is documented to reject.
    if (authIssue) return;

    const mode = connectionMode(snapshot, provider);
    if (mode === 'unavailable') {
      // Defensive: the button is disabled, but a programmatic click must never
      // reach the server for a flow that is not implemented.
      setTooltip({
        provider,
        text: `${COMING_SOON} — the ${providerName(provider)} connection is not configured yet.`,
      });
      return;
    }
    if (mode === 'pat') {
      setTokenError(null);
      setTokenProvider(provider);
      return;
    }

    setBusyProvider(provider);
    try {
      await beginPluginConnection(provider);
    } catch (error) {
      reportFailure(error, `Could not start the ${providerName(provider)} connection.`);
      setBusyProvider(null);
    }
  }

  async function submitToken(token: string) {
    if (!tokenProvider) return;
    const provider = tokenProvider;
    setTokenBusy(true);
    setTokenError(null);
    try {
      const connection = await connectPluginWithToken(provider, token);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              connections: [
                ...current.connections.filter((item) => item.provider !== provider),
                connection,
              ],
            }
          : current,
      );
      setTokenProvider(null);
      setSuccess(`${providerName(provider)} connected successfully.`);
      toast.success(`${providerName(provider)} connected.`);
    } catch (error) {
      const message = describePluginError(
        error,
        `Could not verify that ${providerName(provider)} token.`,
      );
      // Keep the modal open so the token can be replaced without restarting.
      setTokenError(message);
      setActionError(message);
      toast.error(message);
    } finally {
      setTokenBusy(false);
    }
  }

  async function refresh(provider: PluginProviderId, connection: PluginConnection) {
    setActionError(null);
    setBusyProvider(provider);
    try {
      const updated = await refreshPluginConnection(provider, connection.id);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              connections: current.connections.map((item) =>
                item.id === updated.id ? updated : item,
              ),
            }
          : current,
      );
      setSuccess(`${providerName(provider)} connection refreshed.`);
      toast.success(`${providerName(provider)} connection refreshed.`);
    } catch (error) {
      reportFailure(error, `Could not refresh the ${providerName(provider)} connection.`);
      await reloadConnections();
    } finally {
      setBusyProvider(null);
    }
  }

  async function disconnect(provider: PluginProviderId, connection: PluginConnection) {
    setActionError(null);
    setBusyProvider(provider);
    try {
      await disconnectPluginConnection(provider, connection.id);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              connections: current.connections.filter((item) => item.id !== connection.id),
            }
          : current,
      );
      setSuccess(`${providerName(provider)} disconnected.`);
      toast.success(`${providerName(provider)} disconnected.`);
      setDisconnectingId(null);
    } catch (error) {
      reportFailure(error, `Could not disconnect ${providerName(provider)}.`);
    } finally {
      setBusyProvider(null);
    }
  }

  const tokenTarget = tokenProvider ? tokenProviders[tokenProvider] : undefined;

  return (
    <section className="kv-plugins" aria-labelledby="plugins-title">
      <div className="kv-plugins-inner">
        {tokenProvider && tokenTarget && (
          <AccessTokenDialog
            providerName={providerName(tokenProvider)}
            tokenLabel={tokenTarget.tokenLabel}
            helpUrl={tokenTarget.helpUrl}
            busy={tokenBusy}
            error={tokenError}
            onCancel={() => {
              if (tokenBusy) return;
              setTokenProvider(null);
              setTokenError(null);
            }}
            onSubmit={submitToken}
          />
        )}
        <header className="kv-plugins-heading">
          <div>
            <p className="kv-plugins-eyebrow">KAVORA WORKSPACE</p>
            <h1 id="plugins-title">Plugins</h1>
            <p className="kv-plugins-intro">
              Connect the tools you use. GitHub authorizes with an OAuth redirect; Supabase connects
              with a personal access token. Providers still being configured are marked{' '}
              {COMING_SOON}.
            </p>
          </div>
          <button
            type="button"
            className="kv-plugin-refresh-all"
            onClick={() => void reloadConnections()}
            disabled={loading}
          >
            <RefreshCw aria-hidden="true" className={loading ? 'is-spinning' : ''} />
            Refresh status
          </button>
        </header>

        {authIssue && (
          <div className="kv-plugins-auth-banner" role="status">
            <span className="kv-plugins-auth-mark" aria-hidden="true">
              <LogIn />
            </span>
            <div className="kv-plugins-auth-body">
              <strong>{AUTH_COPY[authIssue].title}</strong>
              <p>{AUTH_COPY[authIssue].detail}</p>
            </div>
            <Link className="kv-plugins-auth-action" href={SIGN_IN_HREF}>
              {AUTH_COPY[authIssue].action}
            </Link>
          </div>
        )}

        {apiError && (
          <div className="kv-plugins-notice" role="alert">
            <span className="kv-plugins-status-dot" aria-hidden="true" />
            <div>
              <strong>Could not load connection status</strong>
              <p>{apiError}</p>
              <div className="kv-plugins-notice-actions">
                <button
                  type="button"
                  className="kv-plugin-inline-action"
                  onClick={() => void reloadConnections()}
                  disabled={loading}
                >
                  Try again
                </button>
              </div>
            </div>
          </div>
        )}

        {!apiError && !authIssue && sessionStatus !== 'none' && accountEmail && (
          <p className="kv-plugins-account">
            Signed in as <strong>{accountEmail}</strong>
            <Link href="/settings/profile">Account settings</Link>
          </p>
        )}

        {success && (
          <div className="kv-plugins-success" role="status">
            <Check aria-hidden="true" />
            <span>{success}</span>
            <button type="button" aria-label="Dismiss message" onClick={() => setSuccess(null)}>
              <X aria-hidden="true" />
            </button>
          </div>
        )}

        {snapshot && !snapshot.readiness.serverProvidersEnabled && (
          <div className="kv-plugins-notice" role="status">
            <span className="kv-plugins-status-dot" aria-hidden="true" />
            <div>
              <strong>Provider connections are disabled</strong>
              <p>Ask your workspace administrator to enable provider connections.</p>
            </div>
          </div>
        )}

        {actionError && (
          <div className="kv-plugins-error" role="alert">
            <span>{actionError}</span>
            <button type="button" aria-label="Dismiss error" onClick={() => setActionError(null)}>
              <X aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="kv-plugins-controls">
          <label className="kv-plugins-search">
            <Search aria-hidden="true" />
            <span className="sr-only">Search plugins</span>
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search plugins"
            />
            {query && (
              <button type="button" aria-label="Clear search" onClick={() => setQuery('')}>
                <X aria-hidden="true" />
              </button>
            )}
          </label>
          <div className="kv-plugins-filters" role="group" aria-label="Filter by category">
            {categories.map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={category === item}
                onClick={() => setCategory(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>

        {loading && !snapshot ? (
          <div className="kv-plugins-grid" aria-label="Loading plugins" aria-busy="true">
            {Array.from({ length: 5 }, (_, index) => (
              <div className="kv-plugin-skeleton" key={index} />
            ))}
          </div>
        ) : results.length ? (
          <div className="kv-plugins-grid">
            {results.map((provider) => {
              const connection = snapshot?.connections.find(
                (item) => item.provider === provider.key && item.status !== 'disconnected',
              );
              const setupMessage = readinessMessage(snapshot, provider.key);
              const busy = busyProvider === provider.key;
              const isConnected = connection?.status === 'connected';
              const mode = connectionMode(snapshot, provider.key);
              const unavailable = mode === 'unavailable';
              const tokenMeta = tokenProviders[provider.key];
              // A disabled action always explains itself: setup problem first,
              // otherwise the provider's own "Coming soon" copy.
              const disabledReason = unavailable
                ? `${COMING_SOON} — the ${provider.name} connection is not configured yet.`
                : setupMessage;
              const disabledTitle =
                tooltip?.provider === provider.key ? tooltip.text : disabledReason;
              const connectLabel = unavailable
                ? COMING_SOON
                : tokenMeta
                  ? 'Connect with token'
                  : 'Connect';
              return (
                <article className="kv-plugin-card" key={provider.key}>
                  <div className="kv-plugin-card-top">
                    <span className="kv-provider-mark">
                      <ProviderMark provider={provider.key} />
                    </span>
                    <span className="kv-plugin-category">{provider.category}</span>
                  </div>
                  <h2>{provider.name}</h2>
                  <p className="kv-plugin-description">{provider.description}</p>
                  <div className="kv-plugin-permissions">
                    <span>PERMISSIONS</span>
                    <p>{provider.permissions}</p>
                  </div>
                  <div className="kv-plugin-card-footer">
                    <div className="kv-plugin-connection-info">
                      <span className={`kv-connection-state${isConnected ? ' is-connected' : ''}`}>
                        {loading && !snapshot
                          ? 'Checking status…'
                          : authIssue
                            ? AUTH_COPY[authIssue].status
                            : apiError
                              ? 'Status unavailable'
                              : statusLabel(connection)}
                      </span>
                      {connection?.account.label && (
                        <span className="kv-connection-account">{connection.account.label}</span>
                      )}
                      {setupMessage && snapshot && (
                        <span className="kv-connection-setup">{setupMessage}</span>
                      )}
                    </div>
                    {connection ? (
                      <div className="kv-plugin-actions">
                        {connection.canRefresh &&
                        (connection.status === 'connected' || connection.status === 'expired') ? (
                          <button
                            type="button"
                            className="kv-plugin-action kv-plugin-secondary-action"
                            onClick={() => void refresh(provider.key, connection)}
                            disabled={busy}
                          >
                            {busy ? (
                              <LoaderCircle aria-hidden="true" className="is-spinning" />
                            ) : (
                              'Refresh'
                            )}
                          </button>
                        ) : connection.status !== 'connected' ? (
                          <button
                            type="button"
                            className="kv-plugin-action"
                            onClick={() => void connect(provider.key)}
                            disabled={busy || Boolean(disabledReason)}
                            aria-disabled={unavailable || undefined}
                            title={disabledTitle ?? undefined}
                          >
                            {busy ? (
                              <LoaderCircle aria-hidden="true" className="is-spinning" />
                            ) : (
                              connectLabel
                            )}
                          </button>
                        ) : null}
                        {disconnectingId === connection.id ? (
                          <span className="kv-plugin-disconnect-confirm">
                            <span>Disconnect access?</span>
                            <button
                              type="button"
                              onClick={() => void disconnect(provider.key, connection)}
                              disabled={busy}
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setDisconnectingId(null)}
                              disabled={busy}
                            >
                              Cancel
                            </button>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="kv-plugin-text-action"
                            onClick={() => setDisconnectingId(connection.id)}
                            disabled={busy}
                          >
                            Disconnect
                          </button>
                        )}
                      </div>
                    ) : unavailable ? (
                      <span className="kv-plugin-unavailable">
                        <button
                          type="button"
                          className="kv-plugin-action is-unavailable"
                          onClick={() => void connect(provider.key)}
                          aria-disabled="true"
                          disabled
                          title={disabledTitle ?? undefined}
                          aria-describedby={`kv-plugin-coming-soon-${provider.key}`}
                        >
                          <Lock aria-hidden="true" />
                          {connectLabel}
                        </button>
                        <span
                          className="kv-plugin-coming-soon"
                          id={`kv-plugin-coming-soon-${provider.key}`}
                        >
                          {COMING_SOON}
                        </span>
                      </span>
                    ) : authIssue ? (
                      // A guest gets a real path forward instead of a dead,
                      // disabled "Connect" button.
                      <Link className="kv-plugin-action" href={SIGN_IN_HREF}>
                        <LogIn aria-hidden="true" />
                        {AUTH_COPY[authIssue].action}
                      </Link>
                    ) : (
                      <button
                        type="button"
                        className="kv-plugin-action"
                        onClick={() => void connect(provider.key)}
                        disabled={busy || Boolean(disabledReason) || Boolean(apiError)}
                        title={disabledTitle ?? undefined}
                      >
                        {busy ? (
                          <>
                            <LoaderCircle aria-hidden="true" className="is-spinning" /> Connecting…
                          </>
                        ) : (
                          connectLabel
                        )}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="kv-plugins-empty" role="status">
            <strong>No plugins found</strong>
            <p>Try a different name or category.</p>
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setCategory('All');
              }}
            >
              Clear filters
            </button>
          </div>
        )}
      </div>
    </section>
  );
}
