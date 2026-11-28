import type { Metadata } from 'next';
import { ProviderHub } from '@/features/providers/ProviderHub';

export const metadata: Metadata = {
  title: 'Provider Hub',
  description: 'Verify live AI connections and configure your Kavora model preferences.',
};

export default function ProvidersPage() {
  return <ProviderHub />;
}
