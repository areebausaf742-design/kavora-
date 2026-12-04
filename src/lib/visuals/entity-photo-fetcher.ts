/**
 * Kavora Visual Entity & Encyclopedia Photo Engine.
 *
 * Fetches verified real-world photos and captions for entities mentioned in
 * user prompts (e.g. "What is Jupiter?", "Who is Albert Einstein?",
 * "Show me the Taj Mahal") from keyless Wikipedia / Wikimedia Commons APIs.
 *
 * Design goals:
 * - Fast: in-memory LRU cache (200 entries, 30-minute TTL) + short fetch timeout.
 * - Resilient: never throws on network errors / timeouts — returns [] gracefully.
 * - Safe: only https Wikimedia/Wikipedia image URLs are surfaced as cards.
 */

export interface VisualCardData {
  title: string;
  imageUrl: string;
  thumbnailUrl: string;
  caption: string;
  sourceUrl: string;
  attribution: string;
}

export interface FetchEntityVisualsOptions {
  timeoutMs?: number;
  limit?: number;
  signal?: AbortSignal;
}

/** Maximum number of cached subjects (LRU eviction). */
export const MAX_CACHE = 200;
/** Alias kept for discoverability. */
export const VISUAL_CACHE_MAX = MAX_CACHE;
/** Cache time-to-live: 30 minutes. */
export const VISUAL_CACHE_TTL_MS = 30 * 60 * 1000;
/** Default fetch timeout when the caller does not supply one. */
export const DEFAULT_VISUAL_TIMEOUT_MS = 1500;
/** Default number of cards returned. */
export const DEFAULT_VISUAL_LIMIT = 3;
/** Upper bound of candidates cached per subject (limit-agnostic cache). */
const MAX_CACHED_PER_SUBJECT = 10;

interface CacheEntry {
  cards: VisualCardData[];
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();

function normalizeCacheKey(subject: string): string {
  return subject.trim().toLowerCase().replace(/\s+/g, ' ');
}

function getCached(key: string): VisualCardData[] | null {
  const entry = cache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return null;
  }
  // Refresh recency for LRU.
  cache.delete(key);
  cache.set(key, entry);
  return entry.cards;
}

function setCached(key: string, cards: VisualCardData[]): void {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { cards, expiresAt: Date.now() + VISUAL_CACHE_TTL_MS });
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

/** Whether a subject already has a fresh cached entry (no network needed). */
export function isVisualCached(subject: string): boolean {
  const key = normalizeCacheKey(subject);
  const entry = cache.get(key);
  if (!entry) return false;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return false;
  }
  return true;
}

/** Number of subjects currently held in the visual cache. */
export function getVisualCacheSize(): number {
  return cache.size;
}

/** Clear the visual cache (tests / administrative resets). */
export function clearVisualCache(): void {
  cache.clear();
}

// ---------------------------------------------------------------------------
// Subject extraction
// ---------------------------------------------------------------------------

const CODING_DEBUGGING_PATTERNS: RegExp[] = [
  /```/,
  /\b(stack\s?trace|traceback|syntax error|runtime error|typeerror|referenceerror|rangeerror|null pointer|segfault|segmentation fault|compile error|compilation error|exception|uncaught)\b/i,
  /\b(debug|debugging|fix (this|the|my|a) (bug|code|error|issue|problem|script|program)|fix bug|fix my code|fix this bug)\b/i,
  /\b(write|create|implement|refactor|optimize|generate) (a |the |me )?(function|code|program|script|class|component|api|endpoint|query|regex|algorithm|test)\b/i,
  /\b(explain|what is|what's|show me|find) (this|the|my) (code|error|function|regex|bug|exception|stack)\b/i,
  /\b(my|this|the) (code|program|script|function|regex|algorithm)\b/i,
  /\bhow (to|do i|can i|would i).*\b(code|coding|program|function|javascript|typescript|python|react|css|html|sql|java|go|rust|node|api|regex|algorithm|bug|error|div|component|endpoint|query)\b/i,
  /\bhow to (center|style|make|create|build|use|install|run|deploy|connect|fetch|parse|format|convert)\b/i,
  /\b(in|using|with) (javascript|typescript|python|react|css|html|sql|java|node|next\.?js|tailwind|regex)\b/i,
  /\b(calculate|compute|solve|integrate|differentiate|factor|simplify|evaluate) (the )?(equation|integral|derivative|matrix|polynomial|expression|limit|sum|product|value)\b/i,
  /\bwhat is \d+\s*[\+\-\*\/\^]\s*\d+/i,
  /\b\d+\s*[\+\-\*\/\^]\s*\d+\s*(=|\?|$)/,
  /\b(2\s*\+\s*2|3\s*\*\s*3|10\s*\/\s*2)\b/,
  /\b(sort|filter|map|reduce|loop|array|object|string|integer|boolean|variable|function|class|interface|enum|import|export|require|npm|pip|git|docker|kubernetes|api key|endpoint)\b.*\b(in|with|using|for)\b.*\b(javascript|typescript|python|react|css|html|sql|java|go|rust|node)\b/i,
];

const GENERIC_SUBJECTS = new Set([
  'this',
  'that',
  'it',
  'the',
  'a',
  'an',
  'me',
  'you',
  'them',
  'him',
  'her',
  'us',
  'this thing',
  'that thing',
  'something',
  'anything',
  'everything',
  'nothing',
  'help',
  'hello',
  'hi',
  'hey',
  'thanks',
  'thank you',
]);

function stripHtml(text: string): string {
  return text
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function truncateCaption(text: string, max = 300): string {
  const clean = stripHtml(text);
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

function cleanSubject(raw: string): string | null {
  let s = raw.trim();
  // Strip trailing punctuation / question marks.
  s = s.replace(/[\s?!.]+$/g, '').trim();
  // Strip trailing "with photos/pictures/images" modifiers.
  s = s.replace(/\s+with\s+(a\s+|an\s+|the\s+)?(photos?|pictures?|images?)$/i, '').trim();
  // Strip trailing politeness / filler.
  s = s.replace(/\s+(please|to me|for me|in detail|briefly|quickly)$/i, '').trim();
  // Strip leading articles.
  s = s.replace(/^(the|a|an)\s+/i, '').trim();
  // Collapse whitespace.
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.length < 2 || s.length > 100) return null;
  if (GENERIC_SUBJECTS.has(s.toLowerCase())) return null;
  // Reject subjects that are purely numeric / math.
  if (/^[\d\s+\-*/^().=]+$/.test(s)) return null;
  // Reject subjects containing code-like tokens.
  if (/[{}[\]<>\\|]/.test(s)) return null;
  if (/=>|function\s*\(|import\s+|const\s+\w+\s*=/.test(s)) return null;
  return s;
}

/**
 * Extract the core entity/subject from a user prompt.
 *
 * Examples:
 * - "What is Jupiter?" -> "Jupiter"
 * - "Who is Albert Einstein?" -> "Albert Einstein"
 * - "Show me the Taj Mahal" -> "Taj Mahal"
 * - "explain photosynthesis with photos" -> "photosynthesis"
 * - "tell me about the James Webb Telescope" -> "James Webb Telescope"
 * - "who was Nikola Tesla" -> "Nikola Tesla"
 *
 * Returns null for purely coding/math/debugging commands and for
 * non-entity questions (how/why/when/where without an entity pattern).
 */
export function extractVisualSubject(prompt: string): string | null {
  if (typeof prompt !== 'string') return null;
  const trimmed = prompt.trim();
  if (!trimmed) return null;

  // Coding / math / debugging intent -> no visuals.
  for (const pattern of CODING_DEBUGGING_PATTERNS) {
    if (pattern.test(trimmed)) return null;
  }
  // Bare math expression anywhere (e.g. "what is 2+2", "calculate 5 * 3").
  if (/\d+\s*[\+\-\*\/]\s*\d+/.test(trimmed) && /\b(what|calculate|compute|solve|how much|how many)\b/i.test(trimmed)) {
    return null;
  }

  // Normalize: strip trailing ?!. for pattern matching, keep original case.
  const cleaned = trimmed.replace(/[\s?!.]+$/g, '').trim();
  if (!cleaned) return null;

  // 1. "show me a picture/photo/image of X" (before generic show-me).
  let match = cleaned.match(
    /^(?:show me\s+)?(?:a\s+|an\s+|the\s+)?(?:picture|photo|image|photos|images|pictures)\s+of\s+(?:the\s+|a\s+|an\s+)?(.+)$/i,
  );
  if (match?.[1]) {
    const subject = cleanSubject(match[1]);
    if (subject) return subject;
  }

  // 2. "what/who/where/when is/are/was/were X"
  match = cleaned.match(
    /^(?:what|who|where|when)\s+(?:is|are|was|were|does|do|did)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i,
  );
  if (match?.[1]) {
    const subject = cleanSubject(match[1]);
    if (subject) return subject;
  }

  // 3. "how does/do/is/are X work/function/operate"
  match = cleaned.match(
    /^how\s+(?:does|do|is|are)\s+(?:the\s+|a\s+|an\s+)?(.+?)\s+(?:work|function|operate)$/i,
  );
  if (match?.[1]) {
    const subject = cleanSubject(match[1]);
    if (subject) return subject;
  }

  // 4. "tell me about X" / "show me X" / "describe X" / "define X" / "explain X" / "about X"
  match = cleaned.match(
    /^(?:tell me about|show me|show|give me|find|search for|look up|describe|define|explain|about)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i,
  );
  if (match?.[1]) {
    const subject = cleanSubject(match[1]);
    if (subject) return subject;
  }

  // 5. "history of X" / "meaning of X" / "definition of X"
  match = cleaned.match(/^(?:history of|meaning of|definition of)\s+(?:the\s+|a\s+|an\s+)?(.+)$/i);
  if (match?.[1]) {
    const subject = cleanSubject(match[1]);
    if (subject) return subject;
  }

  // 6. "learn about X" / "interested in X" / "... about X"
  match = cleaned.match(/\babout\s+(?:the\s+|a\s+|an\s+)?(.+)$/i);
  if (match?.[1]) {
    const subject = cleanSubject(match[1]);
    if (subject) return subject;
  }

  // 7. Non-entity questions -> null.
  if (/^(how|why|when|where|can|could|should|would|is|are|do|does|did)\b/i.test(cleaned)) {
    return null;
  }

  // 8. Bare entity fallback: short prompts without question words.
  const words = cleaned.split(/\s+/).filter(Boolean);
  if (words.length >= 1 && words.length <= 8) {
    // Reject prompts that look like instructions ("please fix...", "help me...").
    if (/^(please|help|fix|write|create|make|do|run|execute|install|deploy)\b/i.test(cleaned)) {
      return null;
    }
    const subject = cleanSubject(cleaned);
    if (subject) return subject;
  }

  return null;
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

function isAllowedImageUrl(url: string): boolean {
  if (!url.startsWith('https://')) return false;
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    return (
      host === 'upload.wikimedia.org' ||
      host === 'commons.wikimedia.org' ||
      host === 'en.wikipedia.org' ||
      host.endsWith('.wikipedia.org') ||
      host === 'images.unsplash.com'
    );
  } catch {
    return false;
  }
}

function wikipediaSummaryUrl(subject: string): string {
  return `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(subject)}`;
}

function commonsSearchUrl(subject: string): string {
  return `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(subject)}&prop=imageinfo&iiprop=url|extmetadata&format=json&origin=*`;
}

const FETCH_HEADERS: Record<string, string> = {
  Accept: 'application/json',
  'User-Agent': 'Kavora/1.0 (https://kavora.app; contact: support@kavora.app)',
};

interface WikipediaSummaryResponse {
  type?: string;
  title?: string;
  extract?: string;
  thumbnail?: { source?: string };
  originalimage?: { source?: string };
  content_urls?: { desktop?: { page?: string } };
}

async function fetchWikipediaCard(
  subject: string,
  signal: AbortSignal,
): Promise<VisualCardData | null> {
  const response = await fetch(wikipediaSummaryUrl(subject), {
    headers: FETCH_HEADERS,
    signal,
  });
  if (!response.ok) return null;
  const data = (await response.json()) as WikipediaSummaryResponse;
  if (data.type === 'disambiguation') return null;
  const imageUrl = data.originalimage?.source ?? data.thumbnail?.source ?? '';
  if (!imageUrl || !isAllowedImageUrl(imageUrl)) return null;
  const thumbnailUrl = data.thumbnail?.source ?? imageUrl;
  const title = (data.title ?? subject).trim() || subject;
  const caption = data.extract ? truncateCaption(data.extract) : title;
  const sourceUrl =
    data.content_urls?.desktop?.page ??
    `https://en.wikipedia.org/wiki/${encodeURIComponent(subject)}`;
  return {
    title,
    imageUrl,
    thumbnailUrl,
    caption,
    sourceUrl,
    attribution: `Wikipedia / ${title}`,
  };
}

interface CommonsPage {
  title?: string;
  imageinfo?: Array<{
    url?: string;
    thumburl?: string;
    descriptionurl?: string;
    extmetadata?: {
      ImageDescription?: { value?: string };
      Artist?: { value?: string };
      LicenseShortName?: { value?: string };
    };
  }>;
}

interface CommonsSearchResponse {
  query?: { pages?: Record<string, CommonsPage> };
}

async function fetchCommonsCards(
  subject: string,
  signal: AbortSignal,
): Promise<VisualCardData[]> {
  const response = await fetch(commonsSearchUrl(subject), {
    headers: FETCH_HEADERS,
    signal,
  });
  if (!response.ok) return [];
  const data = (await response.json()) as CommonsSearchResponse;
  const pages = data.query?.pages;
  if (!pages) return [];
  const cards: VisualCardData[] = [];
  for (const page of Object.values(pages)) {
    const info = page.imageinfo?.[0];
    if (!info?.url || !isAllowedImageUrl(info.url)) continue;
    const rawTitle = (page.title ?? subject).trim();
    const title = rawTitle.replace(/^File:/i, '').trim() || subject;
    const imageUrl = info.url;
    const thumbnailUrl = info.thumburl ?? imageUrl;
    const description = info.extmetadata?.ImageDescription?.value ?? '';
    const caption = description ? truncateCaption(description) : title;
    const sourceUrl =
      info.descriptionurl ?? `https://commons.wikimedia.org/wiki/${encodeURIComponent(rawTitle || subject)}`;
    const artist = info.extmetadata?.Artist?.value ? stripHtml(info.extmetadata.Artist.value) : '';
    const license = info.extmetadata?.LicenseShortName?.value?.trim() ?? '';
    const attribution = [artist, license].filter(Boolean).join(' / ') || 'Wikimedia Commons';
    cards.push({ title, imageUrl, thumbnailUrl, caption, sourceUrl, attribution });
    if (cards.length >= MAX_CACHED_PER_SUBJECT) break;
  }
  return cards;
}

/**
 * Fetch verified visual cards for an entity mentioned in `queryOrPrompt`.
 *
 * Accepts either a raw subject ("Jupiter") or a full prompt
 * ("What is Jupiter?") — the subject is extracted first. Returns up to
 * `limit` cards (default 3). Never throws: network errors, timeouts and
 * malformed payloads all resolve to [].
 */
export async function fetchEntityVisuals(
  queryOrPrompt: string,
  options?: FetchEntityVisualsOptions,
): Promise<VisualCardData[]> {
  try {
    if (typeof queryOrPrompt !== 'string' || !queryOrPrompt.trim()) return [];

    const requestedLimit = options?.limit ?? DEFAULT_VISUAL_LIMIT;
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(10, Math.max(1, Math.trunc(requestedLimit)))
      : DEFAULT_VISUAL_LIMIT;
    const rawTimeout = options?.timeoutMs ?? DEFAULT_VISUAL_TIMEOUT_MS;
    const timeoutMs =
      Number.isFinite(rawTimeout) && rawTimeout > 0 ? Math.trunc(rawTimeout) : DEFAULT_VISUAL_TIMEOUT_MS;

    const subject = extractVisualSubject(queryOrPrompt);
    if (!subject) return [];

    const key = normalizeCacheKey(subject);
    const cached = getCached(key);
    if (cached) return cached.slice(0, limit);

    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const [wikiResult, commonsResult] = await Promise.allSettled([
      fetchWikipediaCard(subject, signal),
      fetchCommonsCards(subject, signal),
    ]);

    const combined: VisualCardData[] = [];
    if (wikiResult.status === 'fulfilled' && wikiResult.value) {
      combined.push(wikiResult.value);
    }
    if (commonsResult.status === 'fulfilled') {
      combined.push(...commonsResult.value);
    }

    // Dedupe by image URL, preserving Wikipedia-first order.
    const seen = new Set<string>();
    const deduped: VisualCardData[] = [];
    for (const card of combined) {
      if (seen.has(card.imageUrl)) continue;
      seen.add(card.imageUrl);
      deduped.push(card);
    }

    const toCache = deduped.slice(0, MAX_CACHED_PER_SUBJECT);
    setCached(key, toCache);
    return toCache.slice(0, limit);
  } catch {
    return [];
  }
}
