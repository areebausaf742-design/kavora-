'use client';

import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Sidebar } from '@/components/layout/Sidebar';
import { PluginsMarketplace } from './PluginsMarketplace';
import { useThemePreference } from '@/features/settings/use-theme-preference';
import type { Thread } from '@/types/workspace';

const noOp = () => {};
const noOpWithId = (id: string) => void id;
const EMPTY_THREADS: Thread[] = [];

export function PluginsWorkspace() {
  const router = useRouter();
  const { setThemePreference } = useThemePreference();
  const [mobileNav, setMobileNav] = useState(false);

  useEffect(() => {
    if (!mobileNav) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMobileNav(false);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [mobileNav]);

  const sidebar = (
    <Sidebar
      threads={EMPTY_THREADS}
      activeId={null}
      collapsed={false}
      pluginsActive
      toggle={() => setMobileNav((open) => !open)}
      newThread={() => router.push('/')}
      // No `search` handler on purpose: this surface lists no chats, so the
      // "Search chats" row is hidden rather than rendered as a dead button.
      select={noOpWithId}
      pin={noOpWithId}
      rename={noOp}
      remove={noOpWithId}
      setTheme={setThemePreference}
      openSettings={() => router.push('/settings')}
      openShortcuts={noOp}
    />
  );

  return (
    <div className="kv-plugins-shell">
      <aside className="kv-plugins-sidebar">{sidebar}</aside>
      {mobileNav && (
        <>
          <button
            type="button"
            className="kv-plugins-scrim"
            aria-label="Close navigation"
            onClick={() => setMobileNav(false)}
          />
          <aside className="kv-plugins-mobile-sidebar" aria-label="Workspace navigation">
            <button
              type="button"
              className="kv-plugins-mobile-close"
              aria-label="Close navigation"
              onClick={() => setMobileNav(false)}
            >
              <X aria-hidden="true" />
            </button>
            {sidebar}
          </aside>
        </>
      )}
      <div className="kv-plugins-stage">
        <header className="kv-plugins-topbar">
          <button
            type="button"
            className="kv-plugins-nav-trigger"
            aria-label="Open navigation"
            aria-expanded={mobileNav}
            onClick={() => setMobileNav(true)}
          >
            <Menu aria-hidden="true" />
          </button>
          <span>Workspace</span>
        </header>
        <main className="kv-plugins-main">
          <PluginsMarketplace />
        </main>
      </div>
    </div>
  );
}
