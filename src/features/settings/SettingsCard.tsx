import type { ReactNode } from 'react';

/** Rounded settings card: 24px radius, 1px border, edge-to-edge separators. */
export function SettingsCard({ children, label }: { children: ReactNode; label?: string }) {
  return (
    <section className="kv-settings-card" aria-label={label}>
      {children}
    </section>
  );
}
