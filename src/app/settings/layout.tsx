import type { ReactNode } from 'react';
import '@/styles/settings.css';

export default function SettingsLayout({ children }: { children: ReactNode }) {
  return <div className="kv-settings-root">{children}</div>;
}
