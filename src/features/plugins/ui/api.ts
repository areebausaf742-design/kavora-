'use client';

import { sessionAuthorization } from '@/features/auth/supabase-session';

export type PluginProviderId = 'github' | 'supabase' | 'vercel' | 'linear' | 'figma';
export type PluginConnectionState =
  'connected' | 'expired' | 'needs_reauth' | 'revoked' | 'disconnected' | 'error';

export interface PluginConnection {
  id: string;
  provider: PluginProviderId;
  status: PluginConnectionState;
  account: {
    id: string;
    label: string | null;
    email: string | null;
    metadata: Record<string, unknown>;
  };
  scopes: string[];
  expiresAt: string | null;
  canRefresh: boolean;
  requiresReauth: boolean;
  lastErrorCode: string | null;
  connectedAt: string;
  updatedAt: string;
}

/**
 * How the provider is connected from the browser.
 *
 * - `oauth`       — Connect starts the provider's OAuth redirect.
 * - `pat`         — Connect opens the inline access-token form.
 * - `unavailable` — no working backend yet; the UI shows "Coming soon".
 */
export type PluginConnectionMode = 'oauth' | 'pat' | 'unavailable';

export interface PluginProviderReadiness {
  id: PluginProviderId;
  displayName: string;
  configured: boolean;
  /** False only when the server knows the provider cannot be connected yet. */
  implemented?: boolean;
  /** False when the provider is OAuth and has no client credentials configured. */
  oauthConfigured?: boolean;
  connectionMode?: PluginConnectionMode;
  defaultScopes: string[];
  notes: string;
}

export interface PluginConnectionsSnapshot {
  ok: true;
  action: 'plugin.connections.list';
  readiness: {
    authConfigured: boolean;
    persistenceConfigured: boolean;
    encryptionConfigured: boolean;
    serverProvidersEnabled: boolean;
  };
  providers: PluginProviderReadiness[];
  connections: PluginConnection[];
}

/**
 * Typed plugin API failure. `code` mirrors the server's
 * `error.code` (e.g. `UNAUTHENTICATED`, `AUTH_UNAVAILABLE`) so the UI can
 * branch on auth state without parsing message text. `status` is the HTTP
 * status. Messages are always safe, server-provided strings.
 */
export class PluginApiError extends Error {
  readonly code: string | null;
  readonly status: number;

  constructor(message: string, options: { code?: string | null; status: number }) {
    super(message);
    this.name = 'PluginApiError';
    this.code = options.code ?? null;
    this.status = options.status;
  }
}

/**
 * Attach the verified Supabase Auth session (shared with settings sync).
 * Guests send no Authorization header and are rejected server-side with
 * 401; expired sessions are refreshed first and never sent stale.
 */
async function authHeaders(): Promise<HeadersInit> {
  const auth = await sessionAuthorization();
  return auth.header ? { Authorization: auth.header } : {};
}

async function parseResponse<T>(response: Response): Promise<T> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new PluginApiError(
      'The plugin service returned an unreadable response. Please try again.',
      { status: response.status },
    );
  }

  if (!response.ok) {
    const body = payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
    const error =
      body.error && typeof body.error === 'object' ? (body.error as Record<string, unknown>) : {};
    const message =
      typeof error.message === 'string'
        ? error.message
        : response.status === 401
          ? 'Sign in to a verified Kavora account before connecting providers.'
          : 'The plugin service could not complete this request. Please try again.';
    const code = typeof error.code === 'string' ? error.code : null;
    throw new PluginApiError(message, { code, status: response.status });
  }

  return payload as T;
}

export async function loadPluginConnections(
  signal?: AbortSignal,
): Promise<PluginConnectionsSnapshot> {
  const response = await fetch('/api/tools?action=plugin.connections.list', {
    method: 'GET',
    headers: { ...(await authHeaders()), Accept: 'application/json' },
    credentials: 'same-origin',
    cache: 'no-store',
    signal: signal ?? AbortSignal.timeout(12_000),
  });
  return parseResponse<PluginConnectionsSnapshot>(response);
}

async function postConnectionAction<T>(body: Record<string, unknown>): Promise<T> {
  const response = await fetch('/api/tools', {
    method: 'POST',
    headers: {
      ...(await authHeaders()),
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    credentials: 'same-origin',
    cache: 'no-store',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  return parseResponse<T>(response);
}

const authorizationEndpoints: Readonly<Record<PluginProviderId, string>> = {
  github: 'https://github.com/login/oauth/authorize',
  supabase: 'https://api.supabase.com/v1/oauth/authorize',
  vercel: 'https://vercel.com/oauth/authorize',
  linear: 'https://linear.app/oauth/authorize',
  figma: 'https://www.figma.com/oauth',
};

export async function beginPluginConnection(
  provider: PluginProviderId,
  navigate: (authorizationUrl: string) => void = (authorizationUrl) =>
    window.location.assign(authorizationUrl),
): Promise<void> {
  const result = await postConnectionAction<{
    ok: true;
    provider: PluginProviderId;
    authorizationUrl: string;
    credentialsConfigured?: boolean;
  }>({ action: 'plugin.connection.start', provider, returnTo: '/plugins' });

  let authorizationUrl: URL;
  try {
    authorizationUrl = new URL(result.authorizationUrl);
  } catch {
    throw new Error('The provider returned an invalid authorization link. Please try again.');
  }
  if (result.provider !== provider) {
    throw new Error(
      'The provider returned a mismatched authorization response. Connection was stopped.',
    );
  }
  // Report (never act on) whether this deployment has the OAuth app configured,
  // so the marketplace can disable the action instead of failing on click.
  if (result.credentialsConfigured === false) {
    throw new PluginApiError(
      `OAuth credentials for ${provider} are not configured on this deployment.`,
      { status: 503, code: 'PROVIDER_NOT_CONFIGURED' },
    );
  }
  if (authorizationUrl.origin + authorizationUrl.pathname !== authorizationEndpoints[provider]) {
    throw new Error(
      'The provider returned an unexpected authorization link. Connection was stopped.',
    );
  }
  navigate(authorizationUrl.href);
}

/**
 * Connect a provider that uses a Personal Access Token (Supabase).
 *
 * The token is sent only in the JSON POST body to the same-origin tools route —
 * never in a URL, query string, or `localStorage` — and the response never
 * contains it. Callers must not log or re-render the value after submission.
 */
export async function connectPluginWithToken(
  provider: PluginProviderId,
  accessToken: string,
): Promise<PluginConnection> {
  const result = await postConnectionAction<{
    ok: true;
    action: 'plugin.connection.pat';
    provider: PluginProviderId;
    connection: PluginConnection;
  }>({ action: 'plugin.connection.pat', provider, accessToken });
  if (result.provider !== provider) {
    throw new PluginApiError(
      'The provider returned a mismatched connection response. Nothing was saved.',
      { status: 502 },
    );
  }
  return result.connection;
}

export async function refreshPluginConnection(
  provider: PluginProviderId,
  connectionId: string,
): Promise<PluginConnection> {
  const result = await postConnectionAction<{ connection: PluginConnection }>({
    action: 'plugin.connection.refresh',
    provider,
    connectionId,
  });
  return result.connection;
}

export async function disconnectPluginConnection(
  provider: PluginProviderId,
  connectionId: string,
): Promise<void> {
  await postConnectionAction({
    action: 'plugin.connection.disconnect',
    provider,
    connectionId,
    revokeRemote: true,
  });
}
