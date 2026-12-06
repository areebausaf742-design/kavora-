/**
 * Credential resolution.
 *
 * The runtime never stores tokens. It asks the provider adapter for a
 * short-lived credential handle, hands it to `invoke`, and drops it. The
 * credential object is never logged, never traced, and never placed in a result.
 *
 * Credentials come from one of two places, both adapter-owned:
 *  - an optional `resolveCredential(connection, signal)` method on the adapter
 *    (additive; the frozen `PluginProviderAdapter` interface does not require it);
 *  - or the adapter's own internal credential store, referenced by
 *    `ServerConnectionIdentity.credentialHandle`.
 *
 * If neither is available, the runtime fails closed with
 * `CONNECTION_NOT_USABLE` rather than attempting the call unauthenticated.
 */
import type {
  AdapterCredential,
  PluginProviderAdapter,
  ServerConnectionIdentity,
  StructuredPluginError,
} from '@/server/plugins/contracts';
import { traceError } from './tracing';

export type CredentialResolver = (
  connection: ServerConnectionIdentity,
  signal?: AbortSignal,
) => Promise<
  { ok: true; credential: AdapterCredential } | { ok: false; error: StructuredPluginError }
>;

interface AdapterWithCredentialHook extends PluginProviderAdapter {
  resolveCredential?: (
    connection: ServerConnectionIdentity,
    signal?: AbortSignal,
  ) => Promise<
    { ok: true; credential: AdapterCredential } | { ok: false; error: StructuredPluginError }
  >;
}

/**
 * Build a resolver that delegates to the adapter's optional hook.
 *
 * The returned credential is normalised: only the fields the adapter interface
 * declares survive, so an adapter cannot smuggle extra secret material into a
 * structure the runtime might serialize.
 */
export function createCredentialResolver(): CredentialResolver {
  return async (connection, signal) => {
    const adapter = (connection as ServerConnectionIdentity & {
      __adapter?: AdapterWithCredentialHook;
    }).__adapter;
    if (!adapter?.resolveCredential) {
      return {
        ok: false,
        error: traceError(
          'CONNECTION_NOT_USABLE',
          'No credential source is configured for this connection.',
          { providerId: connection.providerId, retryable: false },
        ),
      };
    }
    try {
      const result = await adapter.resolveCredential(connection, signal);
      if (!result.ok) return result;
      const { credentialHandle, accessToken, baseUrl, metadata } = result.credential;
      return {
        ok: true,
        credential: {
          credentialHandle,
          ...(accessToken ? { accessToken } : {}),
          ...(baseUrl ? { baseUrl } : {}),
          ...(metadata ? { metadata } : {}),
        },
      };
    } catch {
      return {
        ok: false,
        error: traceError('PROVIDER_AUTH', 'Could not resolve credentials for this connection.', {
          providerId: connection.providerId,
          retryable: false,
        }),
      };
    }
  };
}

/**
 * Resolver used by the runtime factory: looks the adapter up by provider id from
 * the runtime's adapter map, then delegates to its optional hook.
 */
export function createAdapterCredentialResolver(
  adapters: ReadonlyMap<string, PluginProviderAdapter>,
): CredentialResolver {
  return async (connection, signal) => {
    const adapter = adapters.get(connection.providerId) as AdapterWithCredentialHook | undefined;
    if (!adapter) {
      return {
        ok: false,
        error: traceError('ADAPTER_UNAVAILABLE', 'No adapter is registered for this provider.', {
          providerId: connection.providerId,
        }),
      };
    }
    if (typeof adapter.resolveCredential !== 'function') {
      return {
        ok: false,
        error: traceError(
          'CONNECTION_NOT_USABLE',
          'The provider adapter does not expose a credential source.',
          { providerId: connection.providerId },
        ),
      };
    }
    try {
      const result = await adapter.resolveCredential(connection, signal);
      if (!result.ok) return result;
      const { credentialHandle, accessToken, baseUrl, metadata } = result.credential;
      return {
        ok: true,
        credential: {
          credentialHandle: credentialHandle || connection.credentialHandle,
          ...(accessToken ? { accessToken } : {}),
          ...(baseUrl ? { baseUrl } : {}),
          ...(metadata ? { metadata } : {}),
        },
      };
    } catch {
      return {
        ok: false,
        error: traceError('PROVIDER_AUTH', 'Could not resolve credentials for this connection.', {
          providerId: connection.providerId,
        }),
      };
    }
  };
}
