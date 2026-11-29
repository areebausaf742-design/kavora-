import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  POST as postResearch,
  clearResearchCache as clearRouteResearchCache,
  resetResearchGuards,
} from '@/app/api/research/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { TAVILY_SEARCH_ENDPOINT, searchTavily } from '@/server/search/tavily';
import { canonicalUrlKey } from '@/server/search/url';
import {
  MAX_WEB_IMAGES,
  RESEARCH_CACHE_MAX_ENTRIES,
  RESEARCH_CACHE_TTL_MS,
  cleanSnippet,
  clearResearchCache,
  enrichWikipediaImages,
  getResearchCacheSize,
  isEntityOrExplanatoryQuery,
  normalizeHits,
  normalizeImages,
  runWebSearch,
  webSearchRateLimiter,
} from '@/server/search/web-search';

const TAVILY_KEY = 'tvly-agent3-test-key';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  resetRateLimitStore();
  resetResearchGuards();
  webSearchRateLimiter.reset();
  clearResearchCache();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'on');
});

afterEach(() => {
  clearResearchCache();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('Tavily visual search payload and image normalization', () => {
  it('requests include_images and include_image_descriptions and normalizes returned images', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
      expect(String(input)).toBe(TAVILY_SEARCH_ENDPOINT);
      const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(sentBody).toMatchObject({
        query: 'James Webb Space Telescope',
        include_images: true,
        include_image_descriptions: true,
      });

      return jsonResponse({
        query: 'James Webb Space Telescope',
        results: [
          {
            title: 'Webb Space Telescope',
            url: 'https://science.nasa.gov/mission/webb/',
            content: 'JWST observes the infrared universe from Sun-Earth L2.',
            published_date: '2026-04-10T00:00:00Z',
          },
        ],
        images: [
          {
            url: 'https://science.nasa.gov/wp-content/uploads/webb-deep-field.jpg?utm_source=tavily#hero',
            title: '<b>Webb</b> First Deep Field',
            description: 'Skip to main content | Infrared view of SMACS 0723 galaxy cluster.',
          },
          {
            // Duplicate of first image via www + tracking param
            url: 'https://www.science.nasa.gov/wp-content/uploads/webb-deep-field.jpg?fbclid=dup',
            description: 'Duplicate image URL',
          },
          'https://images.example.org/jwst-mirror.png',
          {
            url: 'javascript:alert(1)',
            description: 'Unsafe scheme must be dropped',
          },
          {
            url: 'https://user:secret@example.org/private.jpg',
            description: 'Credentialed URL must be dropped',
          },
        ],
      });
    });

    const outcome = await runWebSearch('James Webb Space Telescope', {
      apiKey: TAVILY_KEY,
      includeImages: true,
      fetchImpl,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(outcome.images).toHaveLength(2);
    expect(outcome.images?.[0]).toEqual({
      url: 'https://science.nasa.gov/wp-content/uploads/webb-deep-field.jpg?utm_source=tavily',
      title: 'Webb First Deep Field',
      description: 'Infrared view of SMACS 0723 galaxy cluster.',
      sourceUrl: 'https://science.nasa.gov/mission/webb/',
    });
    expect(outcome.images?.[1]).toEqual({
      url: 'https://images.example.org/jwst-mirror.png',
    });
  });

  it('caps normalized images at MAX_WEB_IMAGES and defaults include_images to false', async () => {
    const rawImages = Array.from({ length: MAX_WEB_IMAGES + 4 }, (_, index) => ({
      url: `https://cdn.example.org/photo-${index}.jpg`,
      description: `Photo ${index}`,
    }));
    expect(normalizeImages(rawImages)).toHaveLength(MAX_WEB_IMAGES);

    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(sentBody.include_images).toBe(false);
      expect(sentBody.include_image_descriptions).toBe(false);
      return jsonResponse({
        query: 'rust borrow checker',
        results: [
          {
            title: 'References and Borrowing',
            url: 'https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html',
            content: 'Rust enforces aliasing XOR mutability at compile time.',
          },
        ],
        images: ['https://cdn.example.org/ignored.jpg'],
      });
    });

    const rawResult = await searchTavily('rust borrow checker', {
      apiKey: TAVILY_KEY,
      fetchImpl,
    });
    expect(rawResult.ok).toBe(true);
    if (rawResult.ok) {
      expect(rawResult.images).toEqual([]);
    }

    const searchOutcome = await runWebSearch('rust borrow checker', {
      apiKey: TAVILY_KEY,
      useCache: false,
      fetchImpl,
    });
    expect(searchOutcome.ok).toBe(true);
    if (searchOutcome.ok) {
      expect(searchOutcome.images).toBeUndefined();
    }
  });
});

describe('Wikipedia REST summary visual enrichment fallback', () => {
  it('enriches entity/explanatory queries from Wikipedia thumbnail.source when Tavily returns no images', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === TAVILY_SEARCH_ENDPOINT) {
        return jsonResponse({
          query: 'What is the Golden Gate Bridge?',
          results: [
            {
              title: 'Golden Gate Bridge overview',
              url: 'https://www.goldengate.org/bridge/history-research/',
              content: 'Suspension bridge spanning the Golden Gate strait in California.',
            },
          ],
          images: [],
        });
      }
      if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
        expect(url).toContain('Golden_Gate_Bridge');
        return jsonResponse({
          type: 'standard',
          title: 'Golden Gate Bridge',
          description: 'Suspension bridge in San Francisco, California',
          extract: 'The Golden Gate Bridge is a suspension bridge spanning the Golden Gate.',
          thumbnail: {
            source:
              'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/GoldenGateBridge-001.jpg/640px-GoldenGateBridge-001.jpg',
            width: 640,
            height: 426,
          },
          content_urls: {
            desktop: {
              page: 'https://en.wikipedia.org/wiki/Golden_Gate_Bridge',
            },
          },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const outcome = await runWebSearch('What is the Golden Gate Bridge?', {
      apiKey: TAVILY_KEY,
      includeImages: true,
      fetchImpl,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(outcome.images).toEqual([
      {
        url: 'https://upload.wikimedia.org/wikipedia/commons/thumb/0/0c/GoldenGateBridge-001.jpg/640px-GoldenGateBridge-001.jpg',
        title: 'Golden Gate Bridge',
        description: 'Suspension bridge in San Francisco, California',
        sourceUrl: 'https://en.wikipedia.org/wiki/Golden_Gate_Bridge',
      },
    ]);
  });

  it('falls back to originalimage.source and resolves exact slug from Wikipedia search hits', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      expect(url).toBe(
        'https://en.wikipedia.org/api/rest_v1/page/summary/Ada_Lovelace',
      );
      return jsonResponse({
        type: 'standard',
        title: 'Ada Lovelace',
        extract: 'English mathematician and writer.',
        originalimage: {
          source: 'https://upload.wikimedia.org/wikipedia/commons/a/a4/Ada_Lovelace_portrait.jpg',
        },
      });
    });

    const enriched = await enrichWikipediaImages(
      'Who was Ada?',
      [
        {
          title: 'Ada Lovelace - Wikipedia',
          url: 'https://en.wikipedia.org/wiki/Ada_Lovelace',
          domain: 'en.wikipedia.org',
          snippet: 'English mathematician known for work on Babbage Analytical Engine.',
        },
      ],
      { fetchImpl },
    );

    expect(enriched).toEqual([
      {
        url: 'https://upload.wikimedia.org/wikipedia/commons/a/a4/Ada_Lovelace_portrait.jpg',
        title: 'Ada Lovelace',
        description: 'English mathematician and writer.',
        sourceUrl: 'https://en.wikipedia.org/wiki/Ada_Lovelace',
      },
    ]);
  });

  it('distinguishes entity/explanatory topics from ephemeral news queries and degrades safely on wiki errors', async () => {
    expect(isEntityOrExplanatoryQuery('Albert Einstein')).toBe(true);
    expect(isEntityOrExplanatoryQuery('Explain photosynthesis')).toBe(true);
    expect(isEntityOrExplanatoryQuery('What is the latest on interest rates?')).toBe(false);
    expect(isEntityOrExplanatoryQuery('breaking news market rally')).toBe(false);

    const fetchImpl = vi.fn<typeof fetch>(async (input) => {
      if (String(input) === TAVILY_SEARCH_ENDPOINT) {
        return jsonResponse({
          query: 'Ada Lovelace',
          results: [
            {
              title: 'Ada Lovelace biography',
              url: 'https://biography.example.org/ada-lovelace',
              content: 'First computer programmer.',
            },
          ],
          images: [],
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const outcome = await runWebSearch('Ada Lovelace', { apiKey: TAVILY_KEY, fetchImpl });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.images).toBeUndefined();
    }
  });
});

describe('in-memory TTL LRU cache (5 minutes, max 100 entries) and clearResearchCache()', () => {
  it('serves normalized repeat queries from cache in < 1ms without extra Tavily calls and resets via clearResearchCache()', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse({
        query: 'quantum computing',
        results: [
          {
            title: 'Quantum Computing Overview',
            url: 'https://ibm.com/topics/quantum-computing',
            content: 'Quantum computers harness superposition and entanglement.',
          },
        ],
        images: [{ url: 'https://ibm.com/images/quantum-cryostat.jpg', description: 'Dilution refrigerator' }],
      }),
    );

    const first = await runWebSearch('  Quantum   Computing ', {
      apiKey: TAVILY_KEY,
      includeImages: true,
      fetchImpl,
    });
    expect(first.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Mutate caller copy to prove cache immutability
    if (first.ok) {
      first.sources[0]!.title = 'MUTATED';
      if (first.images?.[0]) {
        first.images[0].url = 'https://mutated.invalid/';
      }
    }

    const start = performance.now();
    const second = await runWebSearch('quantum computing', {
      apiKey: TAVILY_KEY,
      includeImages: true,
      fetchImpl,
    });
    const elapsedMs = performance.now() - start;

    expect(second.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(elapsedMs).toBeLessThan(5);
    if (second.ok) {
      expect(second.cached).toBe(true);
      expect(second.latencyMs).toBeLessThanOrEqual(1);
      expect(second.sources[0]?.title).toBe('Quantum Computing Overview');
      expect(second.images?.[0]?.url).toBe('https://ibm.com/images/quantum-cryostat.jpg');
    }

    clearResearchCache();
    expect(getResearchCacheSize()).toBe(0);

    const afterClear = await runWebSearch('quantum computing', {
      apiKey: TAVILY_KEY,
      fetchImpl,
    });
    expect(afterClear.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('coalesces parallel identical searches into a single upstream Tavily call', async () => {
    let resolveUpstream!: (res: Response) => void;
    const fetchImpl = vi.fn<typeof fetch>(
      () =>
        new Promise<Response>((resolve) => {
          resolveUpstream = resolve;
        }),
    );

    const p1 = runWebSearch('distributed consensus raft', { apiKey: TAVILY_KEY, fetchImpl });
    const p2 = runWebSearch('  Distributed Consensus Raft  ', { apiKey: TAVILY_KEY, fetchImpl });
    const p3 = runWebSearch('distributed consensus raft', { apiKey: TAVILY_KEY, fetchImpl });

    resolveUpstream(
      jsonResponse({
        query: 'distributed consensus raft',
        results: [
          {
            title: 'Raft Consensus Algorithm',
            url: 'https://raft.github.io/',
            content: 'Raft is a consensus algorithm that is designed to be easy to understand.',
          },
        ],
        images: ['https://raft.github.io/logo/raft-logo.png'],
      }),
    );

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(r1.ok && r2.ok && r3.ok).toBe(true);
  });

  it('expires entries after 5-minute TTL and enforces LRU eviction at MAX_ENTRIES = 100', async () => {
    let currentNow = 1_700_000_000_000;
    const now = () => currentNow;

    const fetchImpl = vi.fn<typeof fetch>(async (_input, init) => {
      const { query } = JSON.parse(String(init?.body)) as { query: string };
      return jsonResponse({
        query,
        results: [
          {
            title: `Result for ${query}`,
            url: `https://docs.example.org/${encodeURIComponent(query)}`,
            content: `Detailed technical reference for ${query}.`,
          },
        ],
        images: [`https://cdn.example.org/${encodeURIComponent(query)}.png`],
      });
    });

    await runWebSearch('ttl-topic', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Within 5-minute TTL -> cache hit
    currentNow += RESEARCH_CACHE_TTL_MS - 1;
    const hit = await runWebSearch('ttl-topic', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(hit.ok && hit.cached).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    // Past 5-minute TTL -> cache miss & re-fetch
    currentNow += 2;
    const expired = await runWebSearch('ttl-topic', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(expired.ok).toBe(true);
    if (expired.ok) expect(expired.cached).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    // Bounded LRU test: insert 100 entries, touch topic-0 to refresh recency, add topic-100 -> topic-1 is evicted
    clearResearchCache();
    fetchImpl.mockClear();

    for (let i = 0; i < RESEARCH_CACHE_MAX_ENTRIES; i += 1) {
      await runWebSearch(`topic-${i}`, { apiKey: TAVILY_KEY, fetchImpl, now });
    }
    expect(getResearchCacheSize()).toBe(RESEARCH_CACHE_MAX_ENTRIES);
    expect(fetchImpl).toHaveBeenCalledTimes(RESEARCH_CACHE_MAX_ENTRIES);

    // Touch topic-0 so it becomes most-recently-used; topic-1 becomes least-recently-used
    const touched = await runWebSearch('topic-0', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(touched.ok && touched.cached).toBe(true);

    // Insert 101st entry -> evicts topic-1, keeps topic-0
    await runWebSearch('topic-100', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(getResearchCacheSize()).toBe(RESEARCH_CACHE_MAX_ENTRIES);
    expect(fetchImpl).toHaveBeenCalledTimes(RESEARCH_CACHE_MAX_ENTRIES + 1);

    const stillCachedZero = await runWebSearch('topic-0', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(stillCachedZero.ok && stillCachedZero.cached).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(RESEARCH_CACHE_MAX_ENTRIES + 1);

    const evictedOne = await runWebSearch('topic-1', { apiKey: TAVILY_KEY, fetchImpl, now });
    expect(evictedOne.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(RESEARCH_CACHE_MAX_ENTRIES + 2);
  });

  it('never caches transient provider failures so immediate retries succeed', async () => {
    let calls = 0;
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limit', { status: 429 });
      }
      return jsonResponse({
        query: 'retryable query',
        results: [
          {
            title: 'Recovered result',
            url: 'https://docs.example.org/recovered',
            content: 'Recovered cleanly on second attempt.',
          },
        ],
        images: ['https://docs.example.org/recovered.png'],
      });
    });

    const first = await runWebSearch('retryable query', { apiKey: TAVILY_KEY, fetchImpl });
    expect(first).toMatchObject({ ok: false, code: 'rate_limited' });
    expect(getResearchCacheSize()).toBe(0);

    const second = await runWebSearch('retryable query', { apiKey: TAVILY_KEY, fetchImpl });
    expect(second.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
});

describe('source deduplication, ranking, and boilerplate-free snippets', () => {
  it('strips scraped navigation/cookie boilerplate and collapses canonical URL duplicates', () => {
    const raw =
      'Skip to main content | Table of contents | Accept all cookies   We use cookies to improve your experience.   PostgreSQL   MVCC\u200B\u00A0maintains snapshot isolation without read locks. | | Sign in | Sign up';
    expect(cleanSnippet(raw)).toBe(
      'PostgreSQL MVCC maintains snapshot isolation without read locks.',
    );

    expect(
      canonicalUrlKey('https://WWW.Docs.Example.gov:443/guide//mvcc/?utm_campaign=spring&msclkid=99&page=2#sec'),
    ).toBe(canonicalUrlKey('http://docs.example.gov:80/guide/mvcc?page=2&gclid=abc'));

    const sources = normalizeHits(
      [
        {
          rank: 0,
          title: 'Random blog mirror',
          url: 'https://blog.example.com/post',
          snippet: 'short note',
          pageDate: undefined,
        },
        {
          rank: 1,
          title: 'PostgreSQL MVCC Concurrency Documentation',
          url: 'https://docs.postgresql.org/current/mvcc.html?utm_source=search',
          snippet: '',
          pageDate: undefined,
        },
        {
          rank: 2,
          title: 'PostgreSQL MVCC Concurrency Documentation (canonical mirror)',
          url: 'https://www.docs.postgresql.org/current/mvcc.html',
          snippet:
            'Skip to main content | PostgreSQL multiversion concurrency control ensures readers never block writers and writers never block readers.',
          pageDate: '2026-02-15T00:00:00Z',
        },
      ],
      'postgresql mvcc concurrency',
    );

    expect(sources).toHaveLength(2);
    expect(sources[0]?.domain).toBe('docs.postgresql.org');
    // Backfilled clean snippet & publishedAt from canonical duplicate
    expect(sources[0]?.snippet).toContain('multiversion concurrency control');
    expect(sources[0]?.snippet).not.toContain('Skip to main content');
    expect(sources[0]?.publishedAt).toBe('2026-02-15T00:00:00.000Z');
  });
});

describe('POST /api/research visual web search and cache integration', () => {
  it('grounds /api/research with Tavily sources + images, caches repeat calls, and resets via clearResearchCache()', async () => {
    vi.stubEnv('TAVILY_SEARCH_API_KEY', TAVILY_KEY);

    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === TAVILY_SEARCH_ENDPOINT) {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(body.include_images).toBe(true);
        expect(body.include_image_descriptions).toBe(true);
        return jsonResponse({
          query: body.query,
          results: [
            {
              title: 'CERN Large Hadron Collider Technical Guide',
              url: 'https://home.cern/science/accelerators/large-hadron-collider?utm_source=x',
              content:
                'Skip to content | The Large Hadron Collider is a 27-kilometre superconducting particle accelerator ring.',
            },
            {
              title: 'CERN LHC Duplicate',
              url: 'https://www.home.cern/science/accelerators/large-hadron-collider',
              content: 'Duplicate article.',
            },
          ],
          images: [
            {
              url: 'https://home.cern/sites/default/files/lhc-tunnel.jpg',
              title: 'LHC Tunnel',
              description: 'Superconducting dipole magnets inside the LHC tunnel.',
            },
          ],
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const makeRequest = () =>
      new Request('http://localhost/api/research', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.42' },
        body: JSON.stringify({
          query: 'Explain the Large Hadron Collider architecture',
          depth: 'deep',
        }),
      });

    const firstRes = await postResearch(makeRequest());
    expect(firstRes.status).toBe(200);
    const firstJson = (await firstRes.json()) as {
      sources: Array<{ title: string; snippet: string; url?: string }>;
      images?: Array<{ url: string; title?: string; description?: string; sourceUrl?: string }>;
      reportMarkdown: string;
      cached?: boolean;
    };

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(firstJson.cached).toBe(false);
    expect(firstJson.sources).toHaveLength(1);
    expect(firstJson.sources[0]?.snippet).not.toContain('Skip to content');
    expect(firstJson.images).toEqual([
      {
        url: 'https://home.cern/sites/default/files/lhc-tunnel.jpg',
        title: 'LHC Tunnel',
        description: 'Superconducting dipole magnets inside the LHC tunnel.',
        sourceUrl: 'https://home.cern/science/accelerators/large-hadron-collider?utm_source=x',
      },
    ]);
    expect(firstJson.reportMarkdown).toContain('[1]');

    // Repeat identical request -> hits fast TTL cache without calling Tavily again
    const secondRes = await postResearch(makeRequest());
    expect(secondRes.status).toBe(200);
    const secondJson = (await secondRes.json()) as { cached?: boolean; images?: unknown[] };
    expect(secondJson.cached).toBe(true);
    expect(secondJson.images).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Clearing via route export invalidates cache
    clearRouteResearchCache();
    const thirdRes = await postResearch(makeRequest());
    expect(thirdRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('enriches /api/research images via Wikipedia when Tavily returns no images and deduplicates supplied sources', async () => {
    vi.stubEnv('TAVILY_SEARCH_API_KEY', TAVILY_KEY);

    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === TAVILY_SEARCH_ENDPOINT) {
        return jsonResponse({
          query: 'Who was Marie Curie?',
          results: [
            {
              title: 'Marie Curie Nobel Prize Biography',
              url: 'https://www.nobelprize.org/prizes/physics/1903/marie-curie/biographical/',
              content: 'Physicist and chemist who conducted pioneering research on radioactivity.',
            },
          ],
          images: [],
        });
      }
      if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
        return jsonResponse({
          type: 'standard',
          title: 'Marie Curie',
          description: 'Polish-born French physicist and chemist (1867–1934)',
          thumbnail: {
            source: 'https://upload.wikimedia.org/wikipedia/commons/c/c8/Marie_Curie_c._1920s.jpg',
          },
          content_urls: {
            desktop: { page: 'https://en.wikipedia.org/wiki/Marie_Curie' },
          },
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await postResearch(
      new Request('http://localhost/api/research', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '198.51.100.43' },
        body: JSON.stringify({
          query: 'Who was Marie Curie?',
          sources: [
            {
              title: 'Short note',
              content: 'Brief.',
              url: 'https://www.nobelprize.org/prizes/physics/1903/marie-curie/?utm_source=x',
            },
            {
              title: 'Full Nobel biographical excerpt',
              content:
                'Skip to main content | Marie Skłodowska Curie pioneered radioactivity research and won two Nobel Prizes.',
              url: 'https://nobelprize.org/prizes/physics/1903/marie-curie',
            },
          ],
        }),
      }),
    );

    expect(response.status).toBe(200);
    const json = (await response.json()) as {
      depth: string;
      sources: Array<{ title: string; snippet: string }>;
      images?: Array<{ url: string; title?: string; sourceUrl?: string }>;
    };
    expect(json.depth).toBe('fast');
    expect(json.sources).toHaveLength(1);
    expect(json.sources[0]?.title).toBe('Full Nobel biographical excerpt');
    expect(json.sources[0]?.snippet).not.toContain('Skip to main content');
    expect(json.images?.[0]).toMatchObject({
      url: 'https://upload.wikimedia.org/wikipedia/commons/c/c8/Marie_Curie_c._1920s.jpg',
      title: 'Marie Curie',
      sourceUrl: 'https://en.wikipedia.org/wiki/Marie_Curie',
    });
  });
});
