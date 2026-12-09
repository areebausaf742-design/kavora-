import type { MetadataRoute } from 'next';

/**
 * Absolute origin for canonical URLs, the sitemap and social metadata.
 *
 * Resolution order:
 * 1. `NEXT_PUBLIC_SITE_URL` — set this in production to the canonical host.
 * 2. `VERCEL_PROJECT_PRODUCTION_URL` — Vercel's stable production domain, which
 *    keeps preview deployments from advertising themselves as canonical.
 * 3. The known production host.
 *
 * A wrong canonical host is worse for SEO than none, so the fallback chain ends
 * at an explicit constant rather than guessing from the request.
 */
export const PRODUCTION_SITE_URL = 'https://kavora-lyart.vercel.app';

export function resolveSiteUrl(env: Record<string, string | undefined> = process.env): string {
  const explicit = env.NEXT_PUBLIC_SITE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const vercel = env.VERCEL_PROJECT_PRODUCTION_URL?.trim();
  if (vercel) return `https://${vercel.replace(/^https?:\/\//, '').replace(/\/+$/, '')}`;
  return PRODUCTION_SITE_URL;
}

/** Pages that are meant to be indexed. Feature pages stay out (see robots.ts). */
export function sitemapEntries(now: Date = new Date()): MetadataRoute.Sitemap {
  const base = resolveSiteUrl();
  return [
    { url: `${base}/`, lastModified: now, changeFrequency: 'weekly', priority: 1 },
    // Historical chat URL: kept crawlable alongside the homepage it rewrites
    // to (next.config.ts), so the alias does not look like an orphan.
    { url: `${base}/chat`, lastModified: now, changeFrequency: 'weekly', priority: 0.9 },
    { url: `${base}/plugins`, lastModified: now, changeFrequency: 'weekly', priority: 0.8 },
    { url: `${base}/artifacts`, lastModified: now, changeFrequency: 'weekly', priority: 0.6 },
    { url: `${base}/privacy`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
    { url: `${base}/terms`, lastModified: now, changeFrequency: 'yearly', priority: 0.3 },
  ];
}
