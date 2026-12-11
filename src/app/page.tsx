import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { LandingPage } from '@/components/landing/LandingPage';
import { SITE_TITLE } from '@/lib/seo';

const LANDING_DESCRIPTION =
  'Kavora is an AI workspace for research, reasoning and building: visible thinking, cited Web Search, Deep Research, plugins and memory you control.';

export const metadata: Metadata = {
  title: { absolute: SITE_TITLE },
  description: LANDING_DESCRIPTION,
  alternates: { canonical: '/' },
  openGraph: { url: '/', title: SITE_TITLE, description: LANDING_DESCRIPTION },
  twitter: { title: SITE_TITLE, description: LANDING_DESCRIPTION },
};

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * Public landing page. The workspace used to live at `/`, so any request that
 * still carries app state in its query string (for example a plugin OAuth
 * callback falling back to `/?plugin_error=…`) is forwarded to `/chat` with
 * the query intact.
 */
export default async function Home({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (Array.isArray(value)) value.forEach((v) => query.append(key, v));
    else if (value !== undefined) query.append(key, value);
  }
  const qs = query.toString();
  if (qs) redirect(`/chat?${qs}`);
  return <LandingPage />;
}
