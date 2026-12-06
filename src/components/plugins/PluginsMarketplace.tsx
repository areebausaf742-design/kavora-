'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Check, LoaderCircle, LogIn, RefreshCw, Search, X } from 'lucide-react';
import { ProviderMark, type ProviderKey } from './ProviderMark';
import {
  beginPluginConnection,
  disconnectPluginConnection,
  loadPluginConnections,
  refreshPluginConnection,
  type PluginConnection,
  type PluginConnectionsSnapshot,
  type PluginProviderId,
} from '@/features/plugins/ui/api';
import { useSessionSnapshot } from '@/features/auth/use-session';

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

function readinessMessage(
  snapshot: PluginConnectionsSnapshot | null,
  provider: PluginProviderId,
): string | null {
  if (!snapshot) return null;
  const providerReady =
    snapshot.providers.find((item) => item.id === provider)?.configured ?? false;
  if (!snapshot.readiness.authConfigured)
    return 'Account verification is not configured on this deployment.';
  if (!snapshot.readiness.serverProvidersEnabled)
    return 'Provider connections are disabled by the workspace administrator.';
  if (!snapshot.readiness.persistenceConfigured)
    return 'Secure connection storage is not configured on this deployment.';
  if (!snapshot.readiness.encryptionConfigured)
    return 'Secure credential encryption is not configured on this deployment.';
  if (!providerReady)
    return `OAuth credentials for ${provider} are not configured on this deployment.`;
  return null;
}

export function PluginsMarketplace() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof categories)[number]>('All');
  const [loading, setLoading] = useState(true);
  const [snapshot, setSnapshot] = useState<PluginConnectionsSnapshot | null>(null);
  const [apiError, setApiError] = useState<string | null>(null);
  const [needsAuth, setNeedsAuth] = useState(false);
  // UI-only view of the stored session; the server re-verifies every request.
  const session = useSessionSnapshot();
  const sessionStatus = session.status;
  const accountEmail = session.email;
  const [actionError, setActionError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [busyProvider, setBusyProvider] = useState<PluginProviderId | null>(null);
  const [disconnectingId, setDisconnectingId] = useState<string | null>(null);

  async function reloadConnections(signal?: AbortSignal) {
    if (!signal?.aborted) {
      setLoading(true);
      setApiError(null);
      setNeedsAuth(false);
    }
    try {
      setSnapshot(await loadPluginConnections(signal));
    } catch (error) {
      if (signal?.aborted) return;
      // 401 (guest / expired) and 403 (not permitted) are account problems,
      // not deployment problems: offer the sign-in path as well as a retry.
      // Read the status defensively so a plain Error still reports honestly.
      const status = (error as { status?: unknown } | null)?.status;
      setNeedsAuth(status === 401 || status === 403);
      setApiError(error instanceof Error ? error.message : 'Connection status is unavailable.');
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
        setActionError('Provider authorization did not complete. You can try connecting again.');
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

  async function connect(provider: PluginProviderId) {
    setActionError(null);
    setBusyProvider(provider);
    try {
      await beginPluginConnection(provider);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not start provider connection.',
      );
      setBusyProvider(null);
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
      setSuccess(
        `${providers.find((item) => item.key === provider)?.name ?? provider} connection refreshed.`,
      );
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not refresh this connection.');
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
      setSuccess(
        `${providers.find((item) => item.key === provider)?.name ?? provider} disconnected.`,
      );
      setDisconnectingId(null);
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : 'Could not disconnect this provider.',
      );
    } finally {
      setBusyProvider(null);
    }
  }

  return (
    <section className="kv-plugins" aria-labelledby="plugins-title">
      <div className="kv-plugins-inner">
        <header className="kv-plugins-heading">
          <div>
            <p className="kv-plugins-eyebrow">KAVORA WORKSPACE</p>
            <h1 id="plugins-title">Plugins</h1>
            <p className="kv-plugins-intro">
              Connect the tools you use. Choose what is available to your workspace, with
              permissions always reviewed at the provider.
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

        {apiError && (
          <div className="kv-plugins-notice" role="alert">
            <span className="kv-plugins-status-dot" aria-hidden="true" />
            <div>
              <strong>Could not load connection status</strong>
              <p>{apiError}</p>
              {needsAuth && (
                <p className="kv-plugins-notice-hint">
                  {sessionStatus === 'expired'
                    ? 'Your session expired. Sign in again — nothing was changed.'
                    : 'Guests can chat and search as before; provider connections need a verified account.'}
                </p>
              )}
              <div className="kv-plugins-notice-actions">
                {needsAuth && (
                  <Link className="kv-plugin-inline-action" href="/sign-in?next=%2Fplugins">
                    <LogIn aria-hidden="true" />
                    {sessionStatus === 'expired'
                      ? 'Sign in again'
                      : 'Sign in to a verified account'}
                  </Link>
                )}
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

        {!apiError && sessionStatus !== 'none' && accountEmail && (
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
                            disabled={busy || Boolean(setupMessage)}
                          >
                            {busy ? (
                              <LoaderCircle aria-hidden="true" className="is-spinning" />
                            ) : (
                              'Reconnect'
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
                    ) : (
                      <button
                        type="button"
                        className="kv-plugin-action"
                        onClick={() => void connect(provider.key)}
                        disabled={busy || Boolean(setupMessage) || Boolean(apiError)}
                        title={setupMessage ?? undefined}
                      >
                        {busy ? (
                          <>
                            <LoaderCircle aria-hidden="true" className="is-spinning" /> Connecting…
                          </>
                        ) : (
                          'Connect'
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
