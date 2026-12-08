'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { loadPluginConnections } from '@/features/plugins/ui/api';
import type { PluginConnection, PluginProviderReadiness } from '@/features/plugins/ui/api';

type PickerState =
  | { status: 'loading' }
  | { status: 'ready'; connections: PluginConnection[]; providers: PluginProviderReadiness[] }
  | { status: 'unauthenticated' }
  | { status: 'failed' };

/** A rejected listing is retried once before the turn gives up on plugins. */
const LISTING_ATTEMPTS = 2;
/** Short backoff between attempts so a rate-limited listing is not hammered. */
const RETRY_DELAY_MS = 250;
/** A listing that never answers must not leave the picker loading forever. */
const LISTING_TIMEOUT_MS = 12_000;

/**
 * A 401 means "this browser has no verified session", which is an account
 * state rather than a transient failure: it is reported as such and never
 * retried. The check is structural (not `instanceof`) so any error carrying
 * the server's status or code is classified correctly.
 */
function isUnauthenticated(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const { status, code } = error as { status?: unknown; code?: unknown };
  return status === 401 || code === 'UNAUTHENTICATED';
}

function providerLabel(
  connection: PluginConnection,
  providers: readonly PluginProviderReadiness[],
): string {
  const provider = providers.find((candidate) => candidate.id === connection.provider);
  return provider?.displayName ?? connection.provider;
}

export function PluginTurnPicker() {
  const [state, setState] = useState<PickerState>({ status: 'loading' });

  useEffect(() => {
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    // One controller owns every attempt: it caps a listing that never answers
    // and is aborted on unmount, so nothing in flight outlives the picker.
    const controller = new AbortController();
    const timeout = setTimeout(() => {
      controller.abort(new DOMException('The plugin listing timed out.', 'TimeoutError'));
    }, LISTING_TIMEOUT_MS);

    const load = async (attempt: number): Promise<void> => {
      try {
        const snapshot = await loadPluginConnections(controller.signal);
        if (!active) return;
        setState({
          status: 'ready',
          // Only genuinely connected accounts are offered for a turn; expired,
          // revoked, and errored connections are never presented as usable.
          connections: (snapshot.connections ?? []).filter(
            (connection) => connection.status === 'connected',
          ),
          providers: snapshot.providers ?? [],
        });
      } catch (error) {
        // After unmount there is nothing to report, whatever the failure was.
        if (!active) return;
        if (isUnauthenticated(error)) {
          setState({ status: 'unauthenticated' });
          return;
        }
        if (attempt < LISTING_ATTEMPTS) {
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            if (active) void load(attempt + 1);
          }, RETRY_DELAY_MS);
          return;
        }
        setState({ status: 'failed' });
      }
    };

    void load(1);
    return () => {
      active = false;
      if (retryTimer) clearTimeout(retryTimer);
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  return (
    <section className="kv-plugin-picker" aria-labelledby="plugin-picker-title">
      <h2 id="plugin-picker-title">Plugins for this turn</h2>
      {state.status === 'loading' ? (
        // Not a `status` region: the terminal states below own that role, so a
        // retry in progress can never be mistaken for a settled result.
        <p aria-live="polite">Loading connected plugins…</p>
      ) : state.status === 'unauthenticated' ? (
        <p className="kv-plugin-picker-message" role="status">
          Sign in to load your connected plugins for this turn.{' '}
          <Link href="/sign-in?next=%2Fplugins" className="kv-plugin-picker-manage">
            Sign in
          </Link>
        </p>
      ) : state.status === 'failed' ? (
        <p className="kv-plugin-picker-message" role="status">
          Connected plugins could not be loaded. No plugin has been selected for this turn.
        </p>
      ) : state.connections.length === 0 ? (
        <p className="kv-plugin-picker-message" role="status">
          No connected plugins are available to select.
        </p>
      ) : (
        <ul className="kv-plugin-picker-list">
          {state.connections.map((connection) => (
            <li key={connection.id} className="kv-plugin-picker-item">
              <strong>{providerLabel(connection, state.providers)}</strong>
              {connection.account.label ? <span>{connection.account.label}</span> : null}
            </li>
          ))}
        </ul>
      )}
      <p className="kv-plugin-picker-note">
        Selecting a plugin never changes its provider permissions. You can review or revoke access with the provider.
      </p>
      <Link href="/plugins" className="kv-plugin-picker-manage">Manage Plugins</Link>
    </section>
  );
}
