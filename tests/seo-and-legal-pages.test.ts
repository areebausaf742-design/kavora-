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
import { PRODUCTION_SITE_URL, resolveSiteUrl, sitemapEntries } from '@/lib/site';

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
        `${base}/artifacts`,
        `${base}/privacy`,
        `${base}/terms`,
      ]),
    );
    // Owner-scoped screens must never be advertised to crawlers.
    expect(urls.some((url) => url.includes('/settings'))).toBe(false);
    expect(urls.some((url) => url.includes('/memory'))).toBe(false);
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
