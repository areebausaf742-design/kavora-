'use client';

import { useEffect, useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import { ProviderMark, type ProviderKey } from './ProviderMark';
import { beginPluginConnection, loadPluginConnections } from '@/features/plugins/ui/api';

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
    permissions: 'Project and deployment access is shown for review during authorization.',
  },
  {
    key: 'linear',
    name: 'Linear',
    category: 'Productivity',
    description: 'Bring issues and project context into planning and follow-up.',
    permissions: 'Workspace and issue access is shown for review during authorization.',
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

export function PluginsMarketplace() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<(typeof categories)[number]>('All');
  const [loading, setLoading] = useState(true);
  const [apiError, setApiError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void loadPluginConnections()
      .catch((error: unknown) => {
        if (!active) return;
        setApiError(error instanceof Error ? error.message : 'Connection status is unavailable.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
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

  async function connect(provider: ProviderKey) {
    setActionError(null);
    try {
      await beginPluginConnection(provider);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Could not start provider connection.');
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
              Connect the tools you use. Choose what is available to your workspace, with permissions always reviewed at the provider.
            </p>
          </div>
        </header>

        {!loading && apiError && (
          <div className="kv-plugins-notice" role="status">
            <span className="kv-plugins-status-dot" aria-hidden="true" />
            <div>
              <strong>Connection status unavailable</strong>
              <p>No connection state is available to confirm connected accounts. Refresh when the service is available.</p>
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

        {loading ? (
          <div className="kv-plugins-grid" aria-label="Loading plugins" aria-busy="true">
            {Array.from({ length: 5 }, (_, index) => (
              <div className="kv-plugin-skeleton" key={index} />
            ))}
          </div>
        ) : results.length ? (
          <div className="kv-plugins-grid">
            {results.map((provider) => (
              <article className="kv-plugin-card" key={provider.key}>
                <div className="kv-plugin-card-top">
                  <span className="kv-provider-mark"><ProviderMark provider={provider.key} /></span>
                  <span className="kv-plugin-category">{provider.category}</span>
                </div>
                <h2>{provider.name}</h2>
                <p className="kv-plugin-description">{provider.description}</p>
                <div className="kv-plugin-permissions">
                  <span>PERMISSIONS</span>
                  <p>{provider.permissions}</p>
                </div>
                <div className="kv-plugin-card-footer">
                  <span className="kv-connection-state">Status unavailable</span>
                  <button type="button" className="kv-plugin-action" onClick={() => void connect(provider.key)}>
                    Connect
                  </button>
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className="kv-plugins-empty" role="status">
            <strong>No plugins found</strong>
            <p>Try a different name or category.</p>
            <button type="button" onClick={() => { setQuery(''); setCategory('All'); }}>Clear filters</button>
          </div>
        )}

      </div>
    </section>
  );
}
