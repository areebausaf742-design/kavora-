// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/visuals/route';
import {
  clearVisualCache,
  extractVisualSubject,
  fetchEntityVisuals,
  getVisualCacheSize,
  isVisualCached,
  MAX_CACHE,
  VISUAL_CACHE_TTL_MS,
} from '@/lib/visuals/entity-photo-fetcher';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const CLIENT = '203.0.113.7';

function getRequest(query: string, client: string = CLIENT): Request {
  const url = `http://t/api/visuals?q=${encodeURIComponent(query)}`;
  return new Request(url, { method: 'GET', headers: { 'x-real-ip': client } });
}

function wikiPayload(subject = 'Jupiter') {
  return {
    type: 'standard',
    title: subject,
    extract: `${subject} is a planet in the Solar System.`,
    thumbnail: { source: `https://upload.wikimedia.org/wikipedia/commons/thumb/${subject}.jpg/320px-${subject}.jpg` },
    originalimage: { source: `https://upload.wikimedia.org/wikipedia/commons/${subject}.jpg` },
    content_urls: { desktop: { page: `https://en.wikipedia.org/wiki/${encodeURIComponent(subject)}` } },
  };
}

function commonsPayload(subject = 'Jupiter') {
  return {
    query: {
      pages: {
        '1': {
          title: `File:${subject}.jpg`,
          imageinfo: [
            {
              url: `https://upload.wikimedia.org/wikipedia/commons/${subject}-commons.jpg`,
              thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/${subject}-commons.jpg/320px-${subject}-commons.jpg`,
              descriptionurl: `https://commons.wikimedia.org/wiki/File:${subject}.jpg`,
              extmetadata: {
                ImageDescription: { value: `<p>${subject} from Commons.</p>` },
                Artist: { value: 'NASA' },
                LicenseShortName: { value: 'Public domain' },
              },
            },
          ],
        },
        '2': {
          title: `File:${subject} detail.png`,
          imageinfo: [
            {
              url: `https://upload.wikimedia.org/wikipedia/commons/${subject}-detail.png`,
              thumburl: `https://upload.wikimedia.org/wikipedia/commons/thumb/${subject}-detail.png/320px-${subject}-detail.png`,
              descriptionurl: `https://commons.wikimedia.org/wiki/File:${subject}_detail.png`,
              extmetadata: {
                ImageDescription: { value: `${subject} detail view.` },
                Artist: { value: 'ESA' },
                LicenseShortName: { value: 'CC BY 4.0' },
              },
            },
          ],
        },
      },
    },
  };
}

function mockVisualFetch(subject = 'Jupiter') {
  const upstream = vi.fn<typeof fetch>(async (input: unknown) => {
    const url = typeof input === 'string' ? input : String((input as Request)?.url ?? input);
    if (url.includes('en.wikipedia.org/api/rest_v1/page/summary/')) {
      return Response.json(wikiPayload(subject));
    }
    if (url.includes('commons.wikimedia.org/w/api.php')) {
      return Response.json(commonsPayload(subject));
    }
    return new Response('not found', { status: 404 });
  });
  vi.stubGlobal('fetch', upstream);
  return upstream;
}

beforeEach(() => {
  resetRateLimitStore();
  clearVisualCache();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearVisualCache();
  resetRateLimitStore();
});

describe('extractVisualSubject', () => {
  it('extracts "Jupiter" from "What is Jupiter?"', () => {
    expect(extractVisualSubject('What is Jupiter?')).toBe('Jupiter');
  });

  it('extracts people and places', () => {
    expect(extractVisualSubject('Who is Albert Einstein?')).toBe('Albert Einstein');
    expect(extractVisualSubject('who was Nikola Tesla')).toBe('Nikola Tesla');
    expect(extractVisualSubject('Show me the Taj Mahal')).toBe('Taj Mahal');
    expect(extractVisualSubject('What is DNA?')).toBe('DNA');
  });

  it('handles tell-me-about / explain-with-photos phrasing', () => {
    expect(extractVisualSubject('tell me about the James Webb Telescope')).toBe('James Webb Telescope');
    expect(extractVisualSubject('explain photosynthesis with photos')).toBe('photosynthesis');
    expect(extractVisualSubject('show me a picture of the Taj Mahal')).toBe('Taj Mahal');
  });

  it('returns null for coding / math / debugging commands', () => {
    expect(extractVisualSubject('fix this bug in my code')).toBeNull();
    expect(extractVisualSubject('write a function to sort an array in javascript')).toBeNull();
    expect(extractVisualSubject('calculate 2+2')).toBeNull();
    expect(extractVisualSubject('debug this error: TypeError cannot read property')).toBeNull();
    expect(extractVisualSubject('how to center a div in css')).toBeNull();
    expect(extractVisualSubject('explain this code')).toBeNull();
  });

  it('returns null for empty / generic prompts', () => {
    expect(extractVisualSubject('')).toBeNull();
    expect(extractVisualSubject('   ')).toBeNull();
    expect(extractVisualSubject('hello')).toBeNull();
  });

  it('returns the bare entity for short prompts', () => {
    expect(extractVisualSubject('Jupiter')).toBe('Jupiter');
    expect(extractVisualSubject('Taj Mahal')).toBe('Taj Mahal');
  });
});

describe('fetchEntityVisuals', () => {
  it('returns verified visual cards from Wikipedia + Commons', async () => {
    mockVisualFetch('Jupiter');
    const visuals = await fetchEntityVisuals('What is Jupiter?');
    expect(visuals.length).toBeGreaterThan(0);
    expect(visuals.length).toBeLessThanOrEqual(3);
    const first = visuals[0]!;
    expect(first.title).toBe('Jupiter');
    expect(first.imageUrl).toContain('upload.wikimedia.org');
    expect(first.thumbnailUrl).toContain('upload.wikimedia.org');
    expect(first.caption.length).toBeGreaterThan(0);
    expect(first.sourceUrl).toContain('wikipedia.org');
    expect(first.attribution).toContain('Wikipedia');
  });

  it('respects the limit option', async () => {
    mockVisualFetch('Jupiter');
    const visuals = await fetchEntityVisuals('Jupiter', { limit: 1 });
    expect(visuals).toHaveLength(1);
  });

  it('caches results and avoids repeat network calls', async () => {
    const upstream = mockVisualFetch('Jupiter');
    const first = await fetchEntityVisuals('What is Jupiter?');
    expect(first.length).toBeGreaterThan(0);
    const callsAfterFirst = upstream.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);
    expect(isVisualCached('Jupiter')).toBe(true);
    expect(getVisualCacheSize()).toBeGreaterThan(0);

    const second = await fetchEntityVisuals('What is Jupiter?');
    expect(second).toEqual(first);
    expect(upstream.mock.calls.length).toBe(callsAfterFirst);
  });

  it('exposes cache bounds (MAX_CACHE=200, TTL=30min)', () => {
    expect(MAX_CACHE).toBe(200);
    expect(VISUAL_CACHE_TTL_MS).toBe(30 * 60 * 1000);
  });

  it('returns [] on network errors without throwing', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => { throw new Error('network down'); }));
    await expect(fetchEntityVisuals('Jupiter')).resolves.toEqual([]);
  });

  it('returns [] on timeout / abort without throwing', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const signal = init?.signal ?? undefined;
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 5000);
          signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
        return Response.json(wikiPayload('Jupiter'));
      }),
    );
    await expect(fetchEntityVisuals('Jupiter', { timeoutMs: 20 })).resolves.toEqual([]);
  });

  it('returns [] for coding prompts without fetching', async () => {
    const upstream = vi.fn<typeof fetch>(async () => Response.json(wikiPayload()));
    vi.stubGlobal('fetch', upstream);
    await expect(fetchEntityVisuals('fix this bug in my code')).resolves.toEqual([]);
    expect(upstream).not.toHaveBeenCalled();
  });

  it('returns [] when upstream returns 404', async () => {
    vi.stubGlobal('fetch', vi.fn<typeof fetch>(async () => new Response('not found', { status: 404 })));
    await expect(fetchEntityVisuals('Jupiter')).resolves.toEqual([]);
  });
});

describe('GET /api/visuals', () => {
  it('returns 200 with visual cards for q=Jupiter', async () => {
    mockVisualFetch('Jupiter');
    const res = await GET(getRequest('Jupiter'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('public, max-age=300');
    const body = (await res.json()) as {
      visuals: Array<{ title: string; imageUrl: string }>;
      subject: string | null;
      cached: boolean;
    };
    expect(body.subject).toBe('Jupiter');
    expect(body.cached).toBe(false);
    expect(body.visuals.length).toBeGreaterThan(0);
    expect(body.visuals[0]!.title).toBe('Jupiter');
  });

  it('marks the second identical request as cached', async () => {
    const upstream = mockVisualFetch('Jupiter');
    const first = await GET(getRequest('Jupiter'));
    expect(first.status).toBe(200);
    const firstBody = (await first.json()) as { cached: boolean };
    expect(firstBody.cached).toBe(false);
    const callsAfterFirst = upstream.mock.calls.length;

    const second = await GET(getRequest('Jupiter'));
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as { cached: boolean; visuals: unknown[] };
    expect(secondBody.cached).toBe(true);
    expect(secondBody.visuals.length).toBeGreaterThan(0);
    expect(upstream.mock.calls.length).toBe(callsAfterFirst);
  });

  it('returns 400 with no-store when q is missing or invalid', async () => {
    mockVisualFetch('Jupiter');
    const missing = await GET(new Request('http://t/api/visuals', { headers: { 'x-real-ip': CLIENT } }));
    expect(missing.status).toBe(400);
    expect(missing.headers.get('Cache-Control')).toBe('no-store');

    const empty = await GET(getRequest('   '));
    expect(empty.status).toBe(400);
    expect(empty.headers.get('Cache-Control')).toBe('no-store');

    const tooLong = await GET(getRequest('x'.repeat(201)));
    expect(tooLong.status).toBe(400);
    expect(tooLong.headers.get('Cache-Control')).toBe('no-store');
  });

  it('returns 200 with empty visuals for coding prompts', async () => {
    mockVisualFetch('Jupiter');
    const res = await GET(getRequest('fix this bug in my code'));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { visuals: unknown[]; subject: string | null };
    expect(body.visuals).toEqual([]);
    expect(body.subject).toBeNull();
  });

  it('returns 429 with no-store once the rate limit is exhausted', async () => {
    mockVisualFetch('Jupiter');
    const limitedClient = '203.0.113.99';
    for (let i = 0; i < 30; i++) {
      const res = await GET(getRequest('Jupiter', limitedClient));
      expect(res.status).toBe(200);
      await res.arrayBuffer();
    }
    const limited = await GET(getRequest('Jupiter', limitedClient));
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Cache-Control')).toBe('no-store');
    expect(Number(limited.headers.get('Retry-After'))).toBeGreaterThan(0);
    const body = (await limited.json()) as { error: { code: string } };
    expect(body.error.code).toBe('RATE_LIMITED');
  });
});
