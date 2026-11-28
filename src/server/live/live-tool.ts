import { runWebSearch } from '@/server/search/web-search';
import { WEB_SEARCH_MAX_QUERY_LENGTH } from '@/server/search/web-search';
import { LIVE_WEB_SEARCH_TOOL_NAME } from './gemini-live';

/**
 * Server-side `web_search` tool for Gemini Live sessions.
 *
 * The Live session runs in the browser with an ephemeral token, so it cannot
 * hold the search provider key. Instead the model's `toolCall` is forwarded to
 * `POST /api/live-tool`, which runs the same search pipeline as chat web search
 * (the shared server handler that also fronts the Tavily migration) and returns
 * a compact, bounded payload for `sendToolResponse`.
 *
 * The tool never throws and never leaks provider detail: any failure becomes a
 * clean empty result so the model can say it could not find reliable sources.
 */

/** Maximum results handed back to the voice model. */
export const LIVE_TOOL_MAX_RESULTS = 3;
/** Snippet budget per result; voice answers do not need full page text. */
export const LIVE_TOOL_SNIPPET_MAX_LENGTH = 240;

export interface LiveToolSource {
  title: string;
  url: string;
  snippet: string;
}

export interface LiveToolResult {
  ok: boolean;
  tool: typeof LIVE_WEB_SEARCH_TOOL_NAME;
  query: string;
  /** Short grounding text the model can speak from. Empty when nothing was retrieved. */
  summary: string;
  sources: LiveToolSource[];
}

export interface LiveToolOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  /** Overrides the provider key; intended for tests. */
  apiKey?: string;
}

function truncate(value: string, maxLength: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= maxLength ? text : `${text.slice(0, maxLength - 1).trimEnd()}…`;
}

/** The canonical empty result: a valid tool response that carries no claim. */
export function emptyLiveToolResult(query: string): LiveToolResult {
  return {
    ok: false,
    tool: LIVE_WEB_SEARCH_TOOL_NAME,
    query,
    summary: '',
    sources: [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Pull `query` out of `{ query }`, `{ args: { query } }`, or `{ input: { query } }`. */
export function readToolQuery(payload: unknown): unknown {
  if (!isRecord(payload)) return undefined;
  if (typeof payload.query === 'string') return payload.query;
  for (const key of ['args', 'input', 'arguments'] as const) {
    const nested = payload[key];
    if (isRecord(nested) && typeof nested.query === 'string') return nested.query;
  }
  return undefined;
}

/** Normalize a model-supplied query; `null` when it is unusable. */
export function normalizeLiveToolQuery(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.includes('\u0000')) return null;
  const query = raw.replace(/\s+/g, ' ').trim();
  if (!query) return null;
  return query.slice(0, WEB_SEARCH_MAX_QUERY_LENGTH);
}

/**
 * Run the shared web-search handler for the voice tool.
 * Always resolves: an empty result on any failure.
 */
export async function runLiveWebSearch(
  rawQuery: unknown,
  options: LiveToolOptions = {},
): Promise<LiveToolResult> {
  const query = normalizeLiveToolQuery(rawQuery);
  if (!query) return emptyLiveToolResult('');

  try {
    const outcome = await runWebSearch(query, {
      signal: options.signal,
      fetchImpl: options.fetchImpl,
      apiKey: options.apiKey,
    });

    if (!outcome.ok || outcome.sources.length === 0) {
      return { ...emptyLiveToolResult(query), ok: outcome.ok };
    }

    const sources = outcome.sources.slice(0, LIVE_TOOL_MAX_RESULTS).map((source) => ({
      title: truncate(source.title, 120),
      url: source.url,
      snippet: truncate(source.snippet, LIVE_TOOL_SNIPPET_MAX_LENGTH),
    }));

    const summary = sources
      .map((source, index) => `[${index + 1}] ${source.title} (${source.url}): ${source.snippet}`)
      .join('\n');

    return {
      ok: true,
      tool: LIVE_WEB_SEARCH_TOOL_NAME,
      query,
      summary,
      sources,
    };
  } catch {
    return emptyLiveToolResult(query);
  }
}
