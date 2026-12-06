'use client';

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

export interface PluginProviderReadiness {
  id: PluginProviderId;
  displayName: string;
  configured: boolean;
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

interface StoredAuthSession {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_at?: unknown;
  user?: { id?: unknown };
}

async function readAccessToken(): Promise<string | null> {
  if (typeof window === 'undefined') return null;
  try {
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (!key || !/^sb-.+-auth-token$/.test(key)) continue;
      const raw = window.localStorage.getItem(key);
      if (!raw) continue;
      const session = JSON.parse(raw) as StoredAuthSession;
      if (
        typeof session.access_token !== 'string' ||
        !session.access_token ||
        typeof session.user?.id !== 'string'
      )
        continue;
      if (
        typeof session.expires_at !== 'number' ||
        session.expires_at > Date.now() / 1000 + 60 ||
        typeof session.refresh_token !== 'string'
      ) {
        return session.access_token;
      }
      const url = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? '').trim().replace(/\/+$/, '');
      const anonKey = (process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? '').trim();
      if (!url || !anonKey) return session.access_token;
      try {
        const refreshed = await fetch(`${url}/auth/v1/token?grant_type=refresh_token`, {
          method: 'POST',
          headers: { apikey: anonKey, 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: session.refresh_token }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!refreshed.ok) return null;
        const nextSession = (await refreshed.json()) as StoredAuthSession;
        if (
          typeof nextSession.access_token !== 'string' ||
          typeof nextSession.user?.id !== 'string'
        )
          return null;
        window.localStorage.setItem(key, JSON.stringify(nextSession));
        return nextSession.access_token;
      } catch {
        return null;
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function authHeaders(): Promise<HeadersInit> {
  const token = await readAccessToken();
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function parseResponse<T>(response: Response): Promise<T> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new Error('The plugin service returned an unreadable response. Please try again.');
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
    throw new Error(message);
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
  if (authorizationUrl.origin + authorizationUrl.pathname !== authorizationEndpoints[provider]) {
    throw new Error(
      'The provider returned an unexpected authorization link. Connection was stopped.',
    );
  }
  navigate(authorizationUrl.href);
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
