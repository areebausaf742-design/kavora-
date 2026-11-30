import type { Metadata } from 'next';
import { SettingsList } from '@/features/settings/SettingsList';

export const metadata: Metadata = {
  title: 'Settings',
  description: 'Kavora settings: appearance, personalization, data, and privacy.',
  robots: { index: false, follow: false },
};

export default function SettingsPage() {
  return <SettingsList />;
}
