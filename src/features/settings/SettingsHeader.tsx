import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';

/**
 * Settings header: 42px row, 42px circular back button, centered 17px
 * semibold title. Sits 12px below the safe-area inset (see settings.css).
 */
export function SettingsHeader({ title, backHref }: { title: string; backHref: string }) {
  return (
    <header className="kv-settings-header">
      <Link href={backHref} className="kv-settings-back" aria-label="Back">
        <ArrowLeft className="kv-settings-back-icon" strokeWidth={2} aria-hidden="true" />
      </Link>
      <h1 className="kv-settings-title">{title}</h1>
    </header>
  );
}
