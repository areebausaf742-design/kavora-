import { useId, type ReactNode } from 'react';

/**
 * Rounded settings card: 16px radius, 1px border, edge-to-edge separators.
 * Renders a visible group heading above the card, linked via
 * aria-labelledby, so the group label is shown (not just an aria-label).
 */
export function SettingsCard({ children, label }: { children: ReactNode; label?: string }) {
  const headingId = useId();

  if (!label) {
    return <section className="kv-settings-card">{children}</section>;
  }

  return (
    <div className="kv-settings-group">
      <h2 id={headingId} className="kv-settings-card-heading">
        {label}
      </h2>
      <section className="kv-settings-card" aria-labelledby={headingId}>
        {children}
      </section>
    </div>
  );
}
