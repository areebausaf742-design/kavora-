'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { loadPluginConnections, type PluginConnection } from '@/features/plugins/ui/api';

export function PluginTurnPicker() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [connections, setConnections] = useState<PluginConnection[]>([]);

  useEffect(() => {
    let active = true;
    void loadPluginConnections()
      .then((snapshot) => {
        if (active)
          setConnections(
            snapshot.connections.filter((connection) => connection.status === 'connected'),
          );
      })
      .catch(() => {
        if (active) setError(true);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section className="kv-plugin-picker" aria-labelledby="plugin-picker-title">
      <h2 id="plugin-picker-title">Plugins for this turn</h2>
      {loading ? (
        <p role="status">Loading connected plugins…</p>
      ) : error ? (
        <p className="kv-plugin-picker-message" role="status">
          Unable to check plugin connections right now. Please try again or manage your plugins.
        </p>
      ) : connections.length === 0 ? (
        <p className="kv-plugin-picker-message" role="status">
          No plugins connected.
        </p>
      ) : (
        <div className="kv-plugin-picker-message">
          <p>Connected plugins:</p>
          <ul>
            {connections.map((connection) => (
              <li key={connection.id}>
                {connection.provider}
                {connection.account.label ? ` — ${connection.account.label}` : ''}
              </li>
            ))}
          </ul>
          <p>Plugin selection for this turn is not available yet.</p>
        </div>
      )}
      <p className="kv-plugin-picker-note">
        Selecting a plugin never changes its provider permissions. You can review or revoke access
        with the provider.
      </p>
      <Link href="/plugins" className="kv-plugin-picker-manage">
        Manage Plugins
      </Link>
    </section>
  );
}
