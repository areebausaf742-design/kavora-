import type { WebSearchErrorCode } from '@/types/web-search';

/** Brave Search Web API endpoint (server-side only; authenticated by header). */
export const BRAVE_SEARCH_ENDPOINT = 'https://api.search.brave.com/res/v1/web/search';

/** A provider result before any validation. Fields are `unknown` on purpose. */
export interface ProviderHit {
  rank: number;
  title: unknown;
  url: unknown;
  snippet: unknown;
  pageDate: unknown;
}

export type ProviderSearchResult =
  { ok: true; hits: ProviderHit[] } | { ok: false; code: WebSearchErrorCode };

export interface BraveSearchOptions {
  apiKey: string;
  count: number;
  timeoutMs: number;
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Call the Brave Web Search API and return raw hits. Network, timeout, and
 * status failures map onto Kavora's error codes; the response body is never
 * forwarded to the browser.
 */
export async function searchBrave(
  query: string,
  options: BraveSearchOptions,
): Promise<ProviderSearchResult> {
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;

  const url = new URL(BRAVE_SEARCH_ENDPOINT);
  url.searchParams.set('q', query);
  url.searchParams.set('count', String(options.count));
  url.searchParams.set('safesearch', 'moderate');

  let response: Response;
  try {
    response = await fetcher(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': options.apiKey,
      },
      cache: 'no-store',
      signal,
    });
  } catch {
    if (timeout.aborted) return { ok: false, code: 'timeout' };
    return { ok: false, code: 'network_error' };
  }

  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 429) return { ok: false, code: 'rate_limited' };
    return { ok: false, code: 'provider_error' };
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (timeout.aborted) return { ok: false, code: 'timeout' };
    return { ok: false, code: 'provider_error' };
  }

  const results = isRecord(payload) && isRecord(payload.web) ? payload.web.results : undefined;
  if (!Array.isArray(results)) return { ok: true, hits: [] };

  const hits: ProviderHit[] = results.slice(0, options.count).flatMap((item, rank) => {
    if (!isRecord(item)) return [];
    return [
      {
        rank,
        title: item.title,
        url: item.url,
        snippet: item.description,
        pageDate: item.page_age,
      },
    ];
  });
  return { ok: true, hits };
}
