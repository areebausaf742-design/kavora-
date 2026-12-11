import type { Metadata } from 'next';

import { WorkspaceShell } from '@/components/layout/WorkspaceShell';

export const metadata: Metadata = {
  title: 'Chat',
  alternates: { canonical: '/chat' },
  openGraph: { url: '/chat' },
};

/** The complete Kavora workspace. `/` is the public landing page. */
export default function ChatPage() {
  return <WorkspaceShell />;
}
