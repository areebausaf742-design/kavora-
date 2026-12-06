import type { Metadata } from 'next';
import { ShareTranscript } from '@/components/share/ShareTranscript';

/**
 * Read-only share links (`/share#t=<token>`).
 *
 * The transcript itself lives in the URL fragment and never reaches the
 * server, so crawlers only ever see the generic shell — which is why these
 * pages are excluded from indexing.
 */
export const metadata: Metadata = {
  title: 'Shared conversation',
  description: 'A read-only conversation shared from Kavora.',
  robots: { index: false, follow: false },
};

export default function SharePage() {
  return (
    <main>
      <ShareTranscript />
    </main>
  );
}