import { resolveSiteUrl } from '@/lib/site';

/**
 * Site-wide SEO copy.
 *
 * Single source of truth for the strings the root layout publishes as
 * `<title>`, `<meta name="description">`, `<meta name="keywords">` and the
 * Open Graph / Twitter card tags, so every surface (and the JSON-LD graph
 * below) says exactly the same thing about Kavora AI.
 */
export const SITE_TITLE = 'Kavora AI | Next-Gen Agentic AI Workspace';

export const SITE_DESCRIPTION =
  'Kavora AI is an advanced autonomous AI agent that reads your GitHub, searches the live web, and manages your workspace. Built for developers and researchers.';

export const SITE_KEYWORDS = [
  'Kavora AI',
  'Kavora',
  'AI Agent',
  'GitHub AI',
  'AI Workspace',
  'Web Search AI',
] as const;

/** Absolute URL of the share preview image (1200×630, app/opengraph-image.png). */
export const OG_IMAGE_PATH = '/opengraph-image.png';

/** Absolute URL of the Twitter card image (1200×630, app/twitter-image.png). */
export const TWITTER_IMAGE_PATH = '/twitter-image.png';

/**
 * Schema.org `SoftwareApplication` graph for the root layout.
 *
 * It tells search engines what Kavora AI is (a web-based developer
 * application) instead of leaving them to guess from copy alone.
 */
export function softwareApplicationJsonLd(siteUrl: string = resolveSiteUrl()) {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'Kavora AI',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Web',
    url: `${siteUrl}/`,
    description: SITE_DESCRIPTION,
  };
}

/**
 * Serialize a JSON-LD graph for a `<script type="application/ld+json">` tag.
 *
 * `JSON.stringify` alone does not scrub `</script>`-shaped payloads, so `<`
 * is escaped to its Unicode equivalent — the exact mitigation recommended by
 * Next.js's JSON-LD guide.
 */
export function serializeJsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}
