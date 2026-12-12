// @vitest-environment node
/**
 * SEO / discoverability / legal-page invariants.
 *
 * Before this change the app had no robots.txt, no sitemap, no manifest, no
 * canonical origin and no privacy or terms page, while the settings screens
 * already claimed a privacy notice existed.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import robots from '@/app/robots';
import sitemap from '@/app/sitemap';
import manifest from '@/app/manifest';
import { metadata } from '@/app/layout';
import { PRODUCTION_SITE_URL, resolveSiteUrl, sitemapEntries } from '@/lib/site';
import {
  SITE_DESCRIPTION,
  SITE_KEYWORDS,
  SITE_TITLE,
  serializeJsonLd,
  softwareApplicationJsonLd,
} from '@/lib/seo';

const root = process.cwd();

describe('canonical origin', () => {
  it('prefers an explicit site URL, then the Vercel production host, then the known host', () => {
    expect(resolveSiteUrl({ NEXT_PUBLIC_SITE_URL: 'https://example.org/' })).toBe(
      'https://example.org',
    );
    expect(resolveSiteUrl({ VERCEL_PROJECT_PRODUCTION_URL: 'kavora.example.com' })).toBe(
      'https://kavora.example.com',
    );
    expect(resolveSiteUrl({})).toBe(PRODUCTION_SITE_URL);
  });
});

describe('robots.txt', () => {
  it('allows the public pages and keeps workspace/API routes out of the index', () => {
    const value = robots();
    const rules = Array.isArray(value.rules) ? value.rules : [value.rules];
    const disallow = rules.flatMap((rule) =>
      Array.isArray(rule.disallow) ? rule.disallow : rule.disallow ? [rule.disallow] : [],
    );
    expect(rules[0]?.userAgent).toBe('*');
    expect(disallow).toEqual(expect.arrayContaining(['/api/', '/settings']));
    expect(value.sitemap).toBe(`${resolveSiteUrl()}/sitemap.xml`);
  });
});

describe('sitemap.xml', () => {
  it('lists only public, indexable pages', () => {
    const urls = sitemap().map((entry) => entry.url);
    const base = resolveSiteUrl();
    expect(urls).toEqual(
      expect.arrayContaining([
        `${base}/`,
        `${base}/chat`,
        `${base}/plugins`,
        `${base}/privacy`,
        `${base}/terms`,
      ]),
    );
    // Owner-scoped screens must never be advertised to crawlers.
    expect(urls.some((url) => url.includes('/settings'))).toBe(false);
    expect(urls.some((url) => url.includes('/memory'))).toBe(false);
    // `/artifacts` was removed with the Artifact feature; it must not be advertised.
    expect(urls.some((url) => url.includes('/artifacts'))).toBe(false);
  });

  it('uses absolute URLs and valid priority/changeFrequency values', () => {
    for (const entry of sitemapEntries(new Date('2026-01-01T00:00:00Z'))) {
      expect(entry.url).toMatch(/^https:\/\//);
      expect(entry.priority).toBeGreaterThan(0);
      expect(entry.priority).toBeLessThanOrEqual(1);
      expect(['daily', 'weekly', 'monthly', 'yearly']).toContain(entry.changeFrequency);
    }
  });
});

describe('manifest', () => {
  it('declares an installable app without claiming offline support', () => {
    const value = manifest();
    expect(value.name).toBe('Kavora');
    expect(value.start_url).toBe('/');
    expect(value.display).toBe('standalone');
    expect(value.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
  });
});

describe('global metadata', () => {
  it('targets the "Kavora AI" keyword with the exact title and description', () => {
    expect(SITE_TITLE).toBe('Kavora AI | Next-Gen Agentic AI Workspace');
    expect(SITE_DESCRIPTION).toBe(
      'Kavora AI is an advanced autonomous AI agent that reads your GitHub, searches the live web, and manages your workspace. Built for developers and researchers.',
    );
    expect(SITE_KEYWORDS).toEqual([
      'Kavora AI',
      'Kavora',
      'AI Agent',
      'GitHub AI',
      'AI Workspace',
      'Web Search AI',
    ]);
    // The root layout publishes them verbatim.
    expect(metadata.title).toEqual({ default: SITE_TITLE, template: '%s | Kavora AI' });
    expect(metadata.description).toBe(SITE_DESCRIPTION);
    expect(metadata.keywords).toEqual([...SITE_KEYWORDS]);
    expect(metadata.metadataBase).toBeInstanceOf(URL);
    expect(metadata.alternates?.canonical).toBe('/');
  });

  it('emits share-ready Open Graph and Twitter card tags', () => {
    expect(metadata.openGraph).toMatchObject({
      type: 'website',
      siteName: 'Kavora AI',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
      url: '/',
    });
    const ogImages = metadata.openGraph?.images;
    const firstOgImage = Array.isArray(ogImages) ? ogImages[0] : ogImages;
    expect(firstOgImage).toMatchObject({ url: '/opengraph-image.png', width: 1200, height: 630 });

    expect(metadata.twitter).toMatchObject({
      card: 'summary_large_image',
      title: SITE_TITLE,
      description: SITE_DESCRIPTION,
    });
    const twitterImages = metadata.twitter?.images;
    expect(Array.isArray(twitterImages) ? twitterImages[0] : twitterImages).toBe(
      '/twitter-image.png',
    );
  });
});

describe('structured data', () => {
  it('declares Kavora AI as a Schema.org SoftwareApplication', () => {
    expect(softwareApplicationJsonLd('https://example.org')).toMatchObject({
      '@context': 'https://schema.org',
      '@type': 'SoftwareApplication',
      name: 'Kavora AI',
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Web',
      url: 'https://example.org/',
    });
  });

  it('escapes markup so a payload cannot break out of the script tag', () => {
    const serialized = serializeJsonLd({ evil: '</script><script>alert(1)</script>' });
    expect(serialized).not.toContain('</script>');
    expect(serialized).toContain('\\u003c/script>');
  });

  it('injects the graph into the root layout behind the CSP nonce', () => {
    const source = readFileSync(join(root, 'src/app/layout.tsx'), 'utf8');
    expect(source).toContain('application/ld+json');
    expect(source).toMatch(/nonce=\{nonce\}/);
    expect(source).toContain('dangerouslySetInnerHTML');
  });
});

describe('plugins page metadata', () => {
  it('carries its own title and canonical URL instead of inheriting the homepage canonical', () => {
    const source = readFileSync(join(root, 'src/app/plugins/page.tsx'), 'utf8');
    expect(source).toContain('export const metadata');
    expect(source).toMatch(/title: 'Plugins'/);
    expect(source).toMatch(/canonical: '\/plugins'/);
  });
});

describe('legal pages', () => {
  it('exists and does not invent compliance claims', () => {
    for (const page of ['privacy', 'terms']) {
      const source = readFileSync(join(root, 'src/app', page, 'page.tsx'), 'utf8');
      expect(source).toContain('export const metadata');
      expect(source).toMatch(/canonical: '\/[a-z]+'/);
      // An unreviewed legal claim is a liability, not a feature.
      expect(source.toLowerCase()).not.toMatch(/\bgdpr compliant\b|\bccpa compliant\b/);
      expect(source.toLowerCase()).toMatch(/reviewed by a lawyer/);
    }
  });

  it('describes only data handling that exists in the repository', () => {
    const privacy = readFileSync(join(root, 'src/app/privacy/page.tsx'), 'utf8');
    // These facts are backed by the workspace store and the owner cookie.
    expect(privacy).toMatch(/browser storage/i);
    expect(privacy).toMatch(/HttpOnly/);
    expect(privacy).toMatch(/Web Search/);
  });

  it('never describes features that were removed from the product', () => {
    // Provider Hub was removed in PR #160. A privacy notice that describes it
    // tells users about controls that no longer exist.
    for (const page of ['privacy', 'terms']) {
      const source = readFileSync(join(root, 'src/app', page, 'page.tsx'), 'utf8');
      expect(source).not.toMatch(/Provider Hub/i);
    }
    for (const doc of ['README.md', 'docs/ARCHITECTURE.md']) {
      const source = readFileSync(join(root, doc), 'utf8');
      expect(source, `${doc} still mentions Provider Hub`).not.toMatch(/Provider Hub/i);
    }
  });
});
