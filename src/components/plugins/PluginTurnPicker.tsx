'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { loadPluginConnections } from '@/features/plugins/ui/api';

export function PluginTurnPicker() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    void loadPluginConnections()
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
          Connected plugins could not be loaded. No plugin has been selected for this turn.
        </p>
      ) : (
        <p className="kv-plugin-picker-message">No connected plugins are available to select.</p>
      )}
      <p className="kv-plugin-picker-note">
        Selecting a plugin never changes its provider permissions. You can review or revoke access with the provider.
      </p>
      <Link href="/plugins" className="kv-plugin-picker-manage">Manage Plugins</Link>
    </section>
  );
}
