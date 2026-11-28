import type { Metadata } from 'next';
import { AnalyticsDashboard } from '@/features/analytics/AnalyticsDashboard';

export const metadata: Metadata = {
  title: 'Kavora Observatory · Performance & Token Telemetry',
  description: 'Inspect local conversation token usage, model efficiency and first-token latency.',
  robots: { index: false, follow: false },
};

export default function AnalyticsPage() {
  return <AnalyticsDashboard />;
}
