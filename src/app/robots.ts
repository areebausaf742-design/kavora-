import type { MetadataRoute } from 'next';
import { resolveSiteUrl } from '@/lib/site';

/**
 * Crawler policy.
 *
 * Workspace and settings screens are owner-scoped and already send
 * `noindex`; they are disallowed here as well so a crawler does not spend
 * budget on them. API routes are never useful to a crawler.
 */
export default function robots(): MetadataRoute.Robots {
  const base = resolveSiteUrl();
  return {
    rules: [
      {
        userAgent: '*',
        allow: '/',
        disallow: ['/api/', '/settings', '/memory', '/settings/'],
      },
    ],
    sitemap: `${base}/sitemap.xml`,
    host: base,
  };
}
