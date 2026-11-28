import {
  MAX_RESEARCH_SOURCES,
  MAX_RESEARCH_SOURCE_CONTENT_LENGTH,
  synthesizeResearch,
  validateResearchRequest,
  type ResearchSourceInput,
} from '@/features/research/research-engine';
import {
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  isServerProvidersEnabled,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';
import { canonicalUrlKey } from '@/server/search/url';
import {
  RESEARCH_CACHE_MAX_ENTRIES,
  RESEARCH_CACHE_TTL_MS,
  WEB_SEARCH_MAX_QUERY_LENGTH,
  cleanSnippet,
  clearResearchCache,
  enrichWikipediaImages,
  registerResearchCacheClearer,
  runWebSearch,
  type WebSearchImage,
} from '@/server/search/web-search';

export { clearResearchCache };

export const RESEARCH_MAX_BODY_BYTES = 256_000;
export const researchRateLimiter = createRateLimiter({
  limit: 20,
  windowMs: 60_000,
  prefix: 'research',
});

const wikiEnrichmentCache = new Map<string, { expiresAt: number; images: WebSearchImage[] }>();
registerResearchCacheClearer(() => {
  wikiEnrichmentCache.clear();
});

export function resetResearchGuards(): void {
  researchRateLimiter.reset();
  clearResearchCache();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Deduplicate researcher-supplied or merged sources by canonical URL and clean
 * noisy scraped boilerplate whitespace from source excerpts.
 */
function deduplicateAndCleanInputs(
  inputs: readonly ResearchSourceInput[],
): ResearchSourceInput[] {
  const result: ResearchSourceInput[] = [];
  const urlIndexMap = new Map<string, number>();
  const textSignatures = new Set<string>();

  for (const input of inputs) {
    const cleanedContent =
      cleanSnippet(input.content, MAX_RESEARCH_SOURCE_CONTENT_LENGTH) || input.content.trim();
    const normalized: ResearchSourceInput = {
      title: input.title,
      content: cleanedContent,
      ...(input.url ? { url: input.url } : {}),
    };

    if (normalized.url) {
      const key = canonicalUrlKey(normalized.url);
      const existingIdx = urlIndexMap.get(key);
      if (existingIdx !== undefined) {
        const existing = result[existingIdx]!;
        if (normalized.content.length > existing.content.length) {
          result[existingIdx] = normalized;
        }
        continue;
      }
      if (result.length >= MAX_RESEARCH_SOURCES) continue;
      urlIndexMap.set(key, result.length);
      result.push(normalized);
      continue;
    }

    const sig = `${normalized.title.toLowerCase()}::${normalized.content.toLowerCase()}`;
    if (textSignatures.has(sig)) continue;
    if (result.length >= MAX_RESEARCH_SOURCES) continue;
    textSignatures.add(sig);
    result.push(normalized);
  }

  return result;
}

async function getCachedWikiImages(
  query: string,
  useCache: boolean,
  signal?: AbortSignal,
): Promise<{ images: WebSearchImage[]; cached: boolean }> {
  const key = query.replace(/\s+/g, ' ').trim().toLowerCase();
  const now = Date.now();

  if (useCache) {
    const hit = wikiEnrichmentCache.get(key);
    if (hit && now < hit.expiresAt) {
      wikiEnrichmentCache.delete(key);
      wikiEnrichmentCache.set(key, hit);
      return { images: hit.images.map((img) => ({ ...img })), cached: true };
    }
    if (hit) wikiEnrichmentCache.delete(key);
  }

  const images = await enrichWikipediaImages(query, [], { signal });
  if (useCache && !signal?.aborted && images.length > 0) {
    while (wikiEnrichmentCache.size >= RESEARCH_CACHE_MAX_ENTRIES) {
      const oldestKey = wikiEnrichmentCache.keys().next().value;
      if (oldestKey === undefined) break;
      wikiEnrichmentCache.delete(oldestKey);
    }
    wikiEnrichmentCache.set(key, {
      expiresAt: Date.now() + RESEARCH_CACHE_TTL_MS,
      images: images.map((img) => ({ ...img })),
    });
  }
  return { images, cached: false };
}

export async function POST(request: Request): Promise<Response> {
  if (contentLengthExceeds(request, RESEARCH_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await researchRateLimiter.checkAsync(getClientKey(request));
  if (!rateLimit.allowed) {
    const response = rateLimitResponse(
      rateLimit,
      'Too many research requests. Please try again later.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const parsed = await readJsonBody(request, RESEARCH_MAX_BODY_BYTES);
  if (!parsed.ok) {
    if (parsed.status === 413) return payloadTooLargeResponse();
    return Response.json(
      { error: 'Request body must contain valid JSON.' },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }
  const payload = parsed.value;
  const rawRecord = isRecord(payload) ? payload : undefined;
  const normalizedPayload =
    rawRecord && rawRecord.depth === undefined ? { ...rawRecord, depth: 'fast' } : payload;

  const validation = validateResearchRequest(normalizedPayload);
  if (!validation.success) {
    return Response.json(
      {
        error: 'Invalid research request.',
        details: validation.errors,
      },
      { status: 400, headers: { 'Cache-Control': 'no-store' } },
    );
  }

  try {
    const includeImages =
      typeof rawRecord?.includeImages === 'boolean' ? rawRecord.includeImages : true;
    const enrichImages =
      typeof rawRecord?.enrichImages === 'boolean' ? rawRecord.enrichImages : true;
    const useCache = typeof rawRecord?.useCache === 'boolean' ? rawRecord.useCache : true;

    const byokTavilyKey =
      request.headers.get('x-tavily-api-key')?.trim() ||
      (typeof rawRecord?.tavilyApiKey === 'string' ? rawRecord.tavilyApiKey.trim() : '');
    const effectiveTavilyKey =
      byokTavilyKey ||
      (isServerProvidersEnabled() ? process.env.TAVILY_SEARCH_API_KEY?.trim() : '');
    const shouldSearchWeb =
      typeof rawRecord?.webSearch === 'boolean'
        ? rawRecord.webSearch
        : Boolean(effectiveTavilyKey);

    const userInputs = validation.data.sources
      ? deduplicateAndCleanInputs(validation.data.sources)
      : undefined;

    let effectiveSources: ResearchSourceInput[] | undefined = userInputs;
    let images: WebSearchImage[] | undefined;
    let cached: boolean | undefined;

    if (shouldSearchWeb && effectiveTavilyKey) {
      const searchQuery = validation.data.query.slice(0, WEB_SEARCH_MAX_QUERY_LENGTH);
      const outcome = await runWebSearch(searchQuery, {
        apiKey: effectiveTavilyKey,
        signal: request.signal,
        includeImages,
        enrichImages,
        useCache,
      });

      if (outcome.ok) {
        images = outcome.images;
        cached = outcome.cached === true;
        const webInputs: ResearchSourceInput[] = outcome.sources.map((source) => ({
          title: source.title,
          content: source.snippet || source.title,
          url: source.url,
        }));

        if (!userInputs || userInputs.length === 0) {
          effectiveSources = deduplicateAndCleanInputs(webInputs);
        } else if (rawRecord?.webSearch === true) {
          effectiveSources = deduplicateAndCleanInputs([...userInputs, ...webInputs]);
        }
      }
    } else if (includeImages && rawRecord?.enrichImages === true) {
      const searchQuery = validation.data.query.slice(0, WEB_SEARCH_MAX_QUERY_LENGTH);
      const wiki = await getCachedWikiImages(searchQuery, useCache, request.signal);
      if (wiki.images.length > 0) {
        images = wiki.images;
        cached = wiki.cached;
      }
    }

    const result = synthesizeResearch({
      ...validation.data,
      ...(effectiveSources !== undefined ? { sources: effectiveSources } : {}),
    });

    return Response.json(
      {
        ...result,
        ...(images && images.length > 0 ? { images } : {}),
        ...(cached !== undefined ? { cached } : {}),
      },
      {
        headers: { 'Cache-Control': 'no-store' },
      },
    );
  } catch {
    return Response.json(
      { error: 'Research synthesis could not be completed. Please try again.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
