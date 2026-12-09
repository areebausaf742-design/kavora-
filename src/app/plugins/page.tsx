import type { Metadata } from 'next';

import { PluginsWorkspace } from '@/components/plugins/PluginsWorkspace';

export const metadata: Metadata = {
  title: 'Plugins',
  description:
    'Browse and connect Kavora AI plugins — GitHub, Supabase, web search and more — to extend your agentic workspace.',
  alternates: { canonical: '/plugins' },
};

export default function PluginsPage() {
  return <PluginsWorkspace />;
}
