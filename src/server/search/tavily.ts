import type { WebSearchErrorCode } from '@/types/web-search';

/** Tavily Search API endpoint (server-side only; authenticated by bearer token). */
export const TAVILY_SEARCH_ENDPOINT = 'https://api.tavily.com/search';

/** A provider result before any validation. Fields are `unknown` on purpose. */
export interface ProviderHit {
  rank: number;
  title: unknown;
  url: unknown;
  snippet: unknown;
  pageDate: unknown;
  score?: unknown;
}

/** A provider image hit before URL and text normalization. */
export interface ProviderImageHit {
  url: unknown;
  title?: unknown;
  description?: unknown;
  sourceUrl?: unknown;
}

export type ProviderSearchResult =
  | { ok: true; hits: ProviderHit[]; images: ProviderImageHit[] }
  | { ok: false; code: WebSearchErrorCode };

export interface TavilySearchOptions {
  apiKey: string;
  count: number;
  timeoutMs: number;
  includeImages?: boolean;
  searchDepth?: 'basic' | 'advanced';
  topic?: 'general' | 'news';
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Map a Tavily HTTP status onto Kavora's error codes. 432 and 433 are the
 * plan and pay-as-you-go usage limits; 429 is request-rate throttling.
 */
function codeForStatus(status: number): WebSearchErrorCode {
  if (status === 432 || status === 433) return 'quota_exhausted';
  if (status === 429) return 'rate_limited';
  return 'provider_error';
}

function parseProviderImages(rawImages: unknown): ProviderImageHit[] {
  if (!Array.isArray(rawImages)) return [];
  return rawImages.flatMap((item): ProviderImageHit[] => {
    if (typeof item === 'string') {
      return [{ url: item }];
    }
    if (!isRecord(item)) return [];
    return [
      {
        url: item.url ?? item.image_url ?? item.src,
        title: item.title ?? item.alt,
        description: item.description ?? item.caption,
        sourceUrl: item.sourceUrl ?? item.source_url ?? item.page_url,
      },
    ];
  });
}

/**
 * Call the Tavily Search API and return raw hits plus optional visual hits.
 * Network, timeout, and status failures map onto Kavora's error codes; the
 * response body is never forwarded to the browser.
 */
export async function searchTavily(
  query: string,
  options: TavilySearchOptions,
): Promise<ProviderSearchResult> {
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const includeImages = options.includeImages ?? true;

  let response: Response;
  try {
    response = await fetcher(TAVILY_SEARCH_ENDPOINT, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        query,
        search_depth: options.searchDepth ?? 'basic',
        topic: options.topic ?? 'general',
        max_results: options.count,
        include_answer: false,
        include_raw_content: false,
        include_images: includeImages,
        include_image_descriptions: includeImages,
      }),
      cache: 'no-store',
      signal,
    });
  } catch {
    if (timeout.aborted) return { ok: false, code: 'timeout' };
    return { ok: false, code: 'network_error' };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return { ok: false, code: codeForStatus(response.status) };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (timeout.aborted) return { ok: false, code: 'timeout' };
    return { ok: false, code: 'provider_error' };
  }

  const results = isRecord(payload) ? payload.results : undefined;
  if (!Array.isArray(results)) return { ok: false, code: 'provider_error' };

  const hits: ProviderHit[] = results.slice(0, options.count).flatMap((item, rank) => {
    if (!isRecord(item)) return [];
    return [
      {
        rank,
        title: item.title,
        url: item.url,
        snippet: item.content,
        pageDate: item.published_date,
        ...(item.score !== undefined ? { score: item.score } : {}),
      },
    ];
  });

  const images = includeImages && isRecord(payload) ? parseProviderImages(payload.images) : [];
  return { ok: true, hits, images };
}
