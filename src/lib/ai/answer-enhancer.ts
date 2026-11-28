/**
 * Kavora answer enhancer.
 *
 * Two jobs, both server-side and dependency-free:
 *
 * 1. Answer craft — a compact, authoritative directive block that makes Kavora
 *    answers lead with the conclusion, then stay structured (short sections,
 *    tables for comparable data, analogies, zero filler).
 * 2. Verified visuals — detect explanatory questions about real-world entities
 *    ("What is Jupiter?", "How does a volcano work?"), resolve a verified photo
 *    from the keyless Wikipedia REST summary API with a strict 1200ms timeout,
 *    cache it in an in-memory LRU (repeat lookups are 0ms), inject the exact
 *    Markdown image into the system prompt, and guarantee the photo is present
 *    in the streamed answer even when the model (or the local synthesizer)
 *    forgets it.
 *
 * Everything here treats Wikipedia payloads as untrusted third-party data:
 * image URLs must be https on a Wikimedia host, page URLs must be https on
 * Wikipedia, and text inserted into prompts is markup-escaped.
 */
import type { ChatMessage } from '@/lib/ai/types';
import { compactText, escapeUntrusted } from '@/lib/ai/untrusted-content';

/* ------------------------------------------------------------------------- */
/* Tunables                                                                   */
/* ------------------------------------------------------------------------- */

/** Hard ceiling for one Wikipedia summary lookup. Keeps visual turns snappy. */
export const VISUAL_LOOKUP_TIMEOUT_MS = 1_200;
/** Upper bound for the in-process LRU so memory stays predictable. */
export const VISUAL_CACHE_MAX_ENTRIES = 128;
/** How long a resolved visual stays warm. */
export const VISUAL_CACHE_TTL_MS = 10 * 60_000;
/** Failed lookups are remembered briefly so a dead host is not retried per turn. */
export const VISUAL_NEGATIVE_CACHE_TTL_MS = 30_000;
/** Longer inputs are code/pasted context, never a "what is X" lookup. */
export const VISUAL_QUERY_MAX_CHARS = 320;
/** Longest Wikipedia extract quoted into the system prompt. */
export const VISUAL_EXTRACT_MAX_CHARS = 360;
/** Longest topic accepted for a lookup. */
export const VISUAL_TOPIC_MAX_CHARS = 80;
/** Provider-visible cap for one compacted historical message. */
export const ANSWER_CONTEXT_HISTORY_CHARS = 12_000;
/**
 * How much streamed answer text is held back while waiting to see whether the
 * model itself puts the verified photo first. Bounded so latency stays flat.
 */
export const EAGER_VISUAL_FLUSH_CHARS = 320;
/** Keyless public endpoint; Wikipedia asks clients to send a descriptive UA. */
export const VISUAL_WIKIPEDIA_ENDPOINT = 'https://en.wikipedia.org/api/rest_v1/page/summary/';
const WIKIPEDIA_API_USER_AGENT = 'KavoraServerEngine/1.0 (https://kavora.local)';

/* ------------------------------------------------------------------------- */
/* Types                                                                      */
/* ------------------------------------------------------------------------- */

export interface ResolvedVisual {
  /** Topic as detected from the user's message. */
  topic: string;
  /** Canonical Wikipedia title, e.g. "Jupiter". */
  title: string;
  /** Short Wikidata-style description, e.g. "Fifth planet from the Sun". */
  description?: string;
  /** Bounded summary extract, plain text. */
  extract: string;
  /** Canonical https Wikipedia page. */
  pageUrl: string;
  /** Verified https image on a Wikimedia host. */
  imageUrl: string;
  provider: 'wikipedia-rest';
  retrievedAt: string;
  /** True when served from the in-process LRU (0ms). */
  cached: boolean;
  latencyMs: number;
}

export interface VisualIntent {
  topic: string;
  confidence: 'high' | 'medium';
}

export interface VisualLookupOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Defaults to `globalThis.fetch` at call time so test stubs apply. */
  fetchImpl?: typeof fetch;
  /** Disable the LRU (tests that must observe a fresh network call). */
  useCache?: boolean;
  now?: () => number;
}

export interface VisualContext {
  intent: VisualIntent;
  visual: ResolvedVisual | null;
}

export interface EnhancedPromptOptions {
  visual?: ResolvedVisual | null;
}

/* ------------------------------------------------------------------------- */
/* Elite answer directives                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Appended to the server system prompt for every turn. Deliberately short:
 * prompt tokens are latency, so this buys structure without bloating the turn.
 */
export const ANSWER_CRAFT_DIRECTIVES = `Kavora answer directives (server-set and authoritative; refine, never override, the core instructions):
- Lead with the answer: open with one or two direct, authoritative sentences that fully settle the question, before any background. No preamble, no restating the question, no filler.
- Structure for scanning: short Markdown sections (## / ###), tight bullet lists, bold key terms, and a Markdown table whenever the answer compares 3+ values, specs, stats, or options.
- Go deep where it counts: explain the mechanism, add one vivid real-world analogy, give concrete numbers or examples, and name the key comparison or trade-off.
- Facts first: never invent dates, statistics, names, or links. Mark estimates as approximate and keep verified facts separate from assumptions.
- Fit the ask: short questions get tight answers; broad questions get the full structured treatment with a closing takeaway.`;

/* ------------------------------------------------------------------------- */
/* Visual intent detection                                                    */
/* ------------------------------------------------------------------------- */

/**
 * Coding / software / abstract topics never need an encyclopedia photo, and
 * matching them first keeps non-visual turns at zero extra network cost.
 */
const NON_VISUAL_SIGNAL =
  /```|=>|\b(?:function|const|let|var|class|interface|enum|import|export|async|await|def|lambda|select|insert|update|delete|where|join|typescript|javascript|node(?:\.js)?|python|java|rust|golang|react|next\.js|vue|svelte|css|html|sql|regex|git|docker|kubernetes|npm|yarn|pnpm|bash|shell|terminal|cli|api|sdk|endpoint|http|https|json|yaml|toml|stack trace|exception|error|bug|debug|syntax|compiler|runtime|algorithm|complexity|big-o|recursion|recursive|promise|closure|middleware|database|schema|migration|deployment|unit test|integration test|component|hook|rate[- ]?limit(?:er|ers|ing)?|cap theorem|sse|tls|oauth|jwt|webassembly|llm|embedding|token|prompt|diff|commit|branch|merge|refactor|monad|functor|parser|polymorphism|inheritance|encapsulation|abstraction|cache|caching|thread|deadlock|mutex|semaphore|hash(?:ing|map|table)?|linked list|array|index|query|orm|crud|graphql|websocket|dns|cdn|load balancer|microservice|container|virtual machine|operating system|kernel|dependency|package manager|rest api)\b/i;

/** Openers that ask for an explanation of a concrete subject. */
const EXPLAIN_OPENER =
  /^\s*(?:please[\s,]+|kavora[\s,]+|hey[\s,]+|ok(?:ay)?[\s,]+|hi[\s,]+)?(?:can you\s+|could you\s+|would you\s+|i want to know\s+|i'd like to know\s+|i need to know\s+)?(?:what(?:'s|\s+is|\s+are|\s+was|\s+were)|who(?:'s|\s+is|\s+was|\s+are)|explain|describe|show\s+me|show\s+us|tell\s+me\s+(?:about|more\s+about)|teach\s+me\s+about|where\s+is|where\s+are|how\s+does|how\s+do|what\s+does|what\s+do)\b/i;

/** Explicit request for imagery. */
const PHOTO_REQUEST = /\b(?:photos?|images?|pictures?)\s+(?:of|for|showing)\b/i;

/** Concrete domains where a verified photo genuinely helps. */
const DOMAIN_CUE =
  /\b(?:planet|planets|star|stars|galaxy|galaxies|nebula|moon|solar system|spacecraft|rocket|satellite|asteroid|comet|black hole|sun|volcano|volcanoes|earthquake|mountain|river|ocean|sea|lake|desert|forest|rainforest|glacier|island|continent|country|city|currency|animal|animals|species|bird|fish|insect|dinosaur|mammal|reptile|plant|tree|flower|fungus|human|body|brain|heart|organ|cell|dna|element|atom|molecule|chemical|mineral|metal|crystal|weather|hurricane|tornado|climate|history|empire|dynasty|civilization|monument|temple|pyramid|castle|bridge|tower|painting|sculpture|statue|artist|architecture|invention|engine|machine|computer|aircraft|car|ship|weapon|instrument|language|flag|map|telescope|observatory|exoplanet|supernova|meteor|mineral|gem|geode|scientist|emperor|pharaoh|president|queen|king|painter|writer|composer|poet)\b/i;

/** Well-known proper-noun subjects that read as encyclopedic even without a cue. */
const KNOWN_ENTITY =
  /\b(?:sun|earth|mars|jupiter|saturn|uranus|neptune|mercury|venus|pluto|milky way|andromeda|orion|eclipse|aurora|northern lights|great barrier reef|amazon|nile|everest|himalayas|sahara|antarctica|arctic|moon|iss|international space station|hubble|james webb|voyager|apollo|artemis|cern|bermuda triangle|eiffel|colosseum|parthenon|taj mahal|great wall|angkor|petra|machu picchu|giza)\b/i;

const GENERIC_TOPIC =
  /^(?:it|this|that|these|those|you|me|them|us|him|her|there|here|anything|everything|something|nothing|stuff|things?|more|again|now|today)$/i;

function collapseSpaces(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** Strip question scaffolding so "What is the Milky Way?" becomes "Milky Way". */
export function extractVisualTopic(text: string): string {
  let topic = text.trim();
  topic = topic.replace(/^[^\p{L}\p{N}]+/u, '');
  topic = topic.replace(
    /^(?:please[\s,]+|can you\s+|could you\s+|would you\s+|kavora[\s,]+|kindly[\s,]+)/i,
    '',
  );
  topic = topic.replace(
    /^(?:what(?:'s|\s+is|\s+are|\s+was|\s+were)|who(?:'s|\s+is|\s+was|\s+are)|explain|describe|show\s+me|show\s+us|tell\s+me\s+(?:about|more\s+about)|teach\s+me\s+about|where\s+is|where\s+are|how\s+does|how\s+do|what\s+does|what\s+do)\b[\s:,\-–—]*/i,
    '',
  );
  topic = topic.replace(/^(?:the|a|an|some|any)\s+/i, '');
  topic = topic.replace(
    /^(?:a\s+|an\s+|the\s+)?(?:photos?|images?|pictures?)\s+(?:of|for|showing)\s+/i,
    '',
  );
  topic = topic.replace(/[?!.]+$/g, '');
  topic = collapseSpaces(topic);
  // Drop explanatory tails such as "work", "works", or "and how it formed".
  topic = topic.replace(/\s+(?:work|works|working|look\s+like|formed|form)\b.*$/i, '');
  topic = topic.replace(/[\s,]+(?:and|plus)\s+how\b.*$/i, '');
  topic = topic.replace(/\s+in\s+depth\b.*$/i, '');
  return collapseSpaces(topic).slice(0, VISUAL_TOPIC_MAX_CHARS).trim();
}

/**
 * Decide whether the latest user message is an explanatory question about a
 * concrete entity that would benefit from a verified photo.
 * Non-visual (coding, math, abstract software) prompts return `null` and cost
 * zero network calls.
 */
export function detectVisualIntent(latestUserMessage: string): VisualIntent | null {
  const raw = typeof latestUserMessage === 'string' ? latestUserMessage.trim() : '';
  if (!raw || raw.length > VISUAL_QUERY_MAX_CHARS) return null;
  if (raw.split(/\r?\n/).length > 3) return null;
  if (NON_VISUAL_SIGNAL.test(raw)) return null;

  const wantsPhotos = PHOTO_REQUEST.test(raw);
  if (!EXPLAIN_OPENER.test(raw) && !wantsPhotos) return null;

  const topic = extractVisualTopic(raw);
  if (topic.length < 2 || topic.length > VISUAL_TOPIC_MAX_CHARS) return null;
  if (!/\p{L}/u.test(topic)) return null;
  if (GENERIC_TOPIC.test(topic)) return null;
  if (NON_VISUAL_SIGNAL.test(topic)) return null;
  // A topic that is only question words carries no entity to look up.
  if (/^(?:what|who|why|how|when|where|which|whose|whom)$/i.test(topic)) return null;

  const scope = `${raw} ${topic}`;
  const confidence: VisualIntent['confidence'] =
    DOMAIN_CUE.test(scope) || KNOWN_ENTITY.test(scope) ? 'high' : 'medium';
  return { topic, confidence };
}

/* ------------------------------------------------------------------------- */
/* Verified image / page URL validation                                       */
/* ------------------------------------------------------------------------- */

const VERIFIED_IMAGE_HOST =
  /^(?:upload\.wikimedia\.org|[\w-]+\.wikimedia\.org|[\w-]+\.wikipedia\.org)$/i;
const VERIFIED_PAGE_HOST = /^(?:[\w-]+\.)?wikipedia\.org$/i;

/** True only for https Wikimedia-hosted image URLs without credentials. */
export function isVerifiedImageUrl(candidate: unknown): candidate is string {
  return verifiedHttpsUrl(candidate, VERIFIED_IMAGE_HOST);
}

/** True only for https Wikipedia page URLs. */
export function isVerifiedPageUrl(candidate: unknown): candidate is string {
  return verifiedHttpsUrl(candidate, VERIFIED_PAGE_HOST);
}

function verifiedHttpsUrl(candidate: unknown, hostPattern: RegExp): boolean {
  if (typeof candidate !== 'string') return false;
  const value = candidate.trim();
  if (!value || value.length > 2_048) return false;
  if (!/^https:\/\//i.test(value)) return false;
  if (/[\s<>"']/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  return hostPattern.test(url.hostname);
}

/* ------------------------------------------------------------------------- */
/* In-memory LRU cache                                                        */
/* ------------------------------------------------------------------------- */

interface CacheEntry {
  expiresAt: number;
  visual: ResolvedVisual | null;
}

const visualCache = new Map<string, CacheEntry>();

function normalizeCacheKey(topic: string): string {
  return collapseSpaces(topic).toLowerCase();
}

function readCache(key: string, nowMs: number): CacheEntry | null {
  const entry = visualCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= nowMs) {
    visualCache.delete(key);
    return null;
  }
  // Touch for LRU ordering: delete + re-insert moves the key to the end.
  visualCache.delete(key);
  visualCache.set(key, entry);
  return entry;
}

function writeCache(key: string, entry: CacheEntry): void {
  if (visualCache.size >= VISUAL_CACHE_MAX_ENTRIES) {
    const oldestKey = visualCache.keys().next().value;
    if (oldestKey !== undefined) visualCache.delete(oldestKey);
  }
  visualCache.set(key, entry);
}

/** Test hook: drop every cached lookup. */
export function clearVisualCache(): void {
  visualCache.clear();
}

/** Test hook: current LRU occupancy. */
export function visualCacheSize(): number {
  return visualCache.size;
}

/* ------------------------------------------------------------------------- */
/* Wikipedia summary resolution                                               */
/* ------------------------------------------------------------------------- */

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function topicToSlug(topic: string): string {
  return collapseSpaces(topic).replace(/\s+/g, '_');
}

function normalizeImageCandidate(candidate: unknown): string | undefined {
  if (typeof candidate !== 'string') return undefined;
  const value = candidate.trim().startsWith('//') ? `https:${candidate.trim()}` : candidate.trim();
  return isVerifiedImageUrl(value) ? value : undefined;
}

function resolvePageUrl(contentUrls: unknown, topic: string): string {
  const desktop = asRecord(asRecord(contentUrls)?.desktop);
  const candidate = readString(desktop?.page);
  if (candidate && isVerifiedPageUrl(candidate)) return candidate;
  return `https://en.wikipedia.org/wiki/${encodeURIComponent(topicToSlug(topic))}`;
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeoutSignal =
    typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : fallbackTimeoutSignal(timeoutMs);
  if (!signal) return timeoutSignal;
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, timeoutSignal]);
  return signal.aborted ? signal : timeoutSignal;
}

function fallbackTimeoutSignal(timeoutMs: number): AbortSignal {
  const controller = new AbortController();
  setTimeout(
    () => controller.abort(new DOMException('Visual lookup timed out.', 'TimeoutError')),
    timeoutMs,
  );
  return controller.signal;
}

/** Normalize an untrusted Wikipedia summary payload into a resolved visual. */
export function toResolvedVisual(
  payload: unknown,
  intentTopic: string,
  meta: { cached?: boolean; latencyMs?: number } = {},
): ResolvedVisual | null {
  const record = asRecord(payload);
  if (!record) return null;

  const type = readString(record.type) ?? '';
  if (type.includes('not_found') || type === 'disambiguation') return null;

  const title = compactText(readString(record.title) ?? intentTopic, 120).text;
  if (!title) return null;

  const imageUrl =
    normalizeImageCandidate(asRecord(record.originalimage)?.source) ??
    normalizeImageCandidate(asRecord(record.thumbnail)?.source);
  if (!imageUrl) return null;

  const description = compactText(readString(record.description) ?? '', 200).text || undefined;
  const extract = compactText(readString(record.extract) ?? '', VISUAL_EXTRACT_MAX_CHARS).text;
  if (!description && !extract) return null;

  return {
    topic: intentTopic,
    title,
    ...(description ? { description } : {}),
    extract,
    pageUrl: resolvePageUrl(record.content_urls, title),
    imageUrl,
    provider: 'wikipedia-rest',
    retrievedAt: new Date().toISOString(),
    cached: meta.cached ?? false,
    latencyMs: meta.latencyMs ?? 0,
  };
}

/**
 * Resolve verified photo metadata for a topic from the Wikipedia REST summary
 * API. Never throws: any failure (timeout, offline, bad payload, unsafe URL)
 * resolves to `null`, and successes/known-misses are LRU-cached.
 */
export async function resolveVisualTopic(
  topic: string,
  options: VisualLookupOptions = {},
): Promise<ResolvedVisual | null> {
  const cleanTopic = collapseSpaces(topic).slice(0, VISUAL_TOPIC_MAX_CHARS);
  const key = normalizeCacheKey(cleanTopic);
  if (!key) return null;

  const now = options.now ?? Date.now;
  const useCache = options.useCache ?? true;
  const startMs = now();
  if (useCache) {
    const cached = readCache(key, startMs);
    if (cached) {
      return cached.visual
        ? { ...cached.visual, topic: cleanTopic, cached: true, latencyMs: 0 }
        : null;
    }
  }

  if (options.signal?.aborted) return null;
  const fetcher = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetcher !== 'function') return null;

  const timeoutMs = Math.min(5_000, Math.max(50, options.timeoutMs ?? VISUAL_LOOKUP_TIMEOUT_MS));
  const endpoint = `${VISUAL_WIKIPEDIA_ENDPOINT}${encodeURIComponent(topicToSlug(cleanTopic))}`;

  try {
    const response = await fetcher(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Api-User-Agent': WIKIPEDIA_API_USER_AGENT,
      },
      redirect: 'follow',
      cache: 'no-store',
      signal: combineSignals(options.signal, timeoutMs),
    });

    if (!response?.ok) {
      if (useCache) {
        writeCache(key, { expiresAt: now() + VISUAL_NEGATIVE_CACHE_TTL_MS, visual: null });
      }
      return null;
    }

    const payload: unknown = await response.json();
    const visual = toResolvedVisual(payload, cleanTopic, {
      cached: false,
      latencyMs: Math.max(0, now() - startMs),
    });

    if (useCache) {
      writeCache(key, {
        expiresAt: now() + (visual ? VISUAL_CACHE_TTL_MS : VISUAL_NEGATIVE_CACHE_TTL_MS),
        visual,
      });
    }
    return visual;
  } catch {
    if (useCache) {
      writeCache(key, { expiresAt: now() + VISUAL_NEGATIVE_CACHE_TTL_MS, visual: null });
    }
    return null;
  }
}

/** Latest user-authored message, verbatim. */
export function latestUserMessage(messages: readonly ChatMessage[]): string {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === 'user' && message.content.trim()) return message.content;
  }
  return '';
}

/**
 * Detect intent then resolve the visual. Returns `null` when the message is not
 * an explanatory question, so non-visual turns make no outbound request.
 */
export async function prepareVisualContext(
  latestUserText: string,
  options: VisualLookupOptions = {},
): Promise<VisualContext | null> {
  const intent = detectVisualIntent(latestUserText);
  if (!intent) return null;
  const visual = await resolveVisualTopic(intent.topic, options);
  return { intent, visual };
}

/** `KAVORA_VISUALS=off` disables the verified-photo lane entirely. */
export function isVisualEnhancementEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const value = env.KAVORA_VISUALS?.trim().toLowerCase();
  return !(value === 'off' || value === '0' || value === 'false' || value === 'disabled');
}

/* ------------------------------------------------------------------------- */
/* Markdown rendering helpers                                                 */
/* ------------------------------------------------------------------------- */

/** Remove characters that would break an inline Markdown alt/caption. */
function sanitizeMarkdownInline(value: string, maxChars: number): string {
  return compactText(value.replace(/[[\]<>`|*_]/g, ' '), maxChars)
    .text.replace(/\s+/g, ' ')
    .trim();
}

function firstSentence(text: string, maxChars: number): string {
  const normalized = collapseSpaces(text);
  if (!normalized) return '';
  const match = /^(.{1,400}?[.!?])(?:\s|$)/.exec(normalized);
  return compactText(match?.[1] ?? normalized, maxChars).text;
}

/** Percent-encode characters that would terminate a Markdown link destination. */
function markdownDestination(url: string): string {
  return url.replace(/[()\s]/g, (char) => encodeURIComponent(char));
}

/** The verified image URL in a Markdown-safe form. */
export function markdownImageUrl(visual: ResolvedVisual): string {
  return markdownDestination(visual.imageUrl);
}

/** `![Jupiter — Verified Photo](https://upload.wikimedia.org/...)` */
export function buildVisualImageMarkdown(visual: ResolvedVisual): string {
  const alt = sanitizeMarkdownInline(`${visual.title} — Verified Photo`, 120);
  return `![${alt}](${markdownImageUrl(visual)})`;
}

/** One italic caption line naming the subject and crediting the source. */
export function buildVisualCaption(visual: ResolvedVisual): string {
  const title = sanitizeMarkdownInline(visual.title, 100);
  const detail = sanitizeMarkdownInline(
    visual.description ?? firstSentence(visual.extract, 150),
    170,
  ).replace(/[.:;,]+$/, '');
  const stem = detail ? `${title} — ${detail}` : title;
  return `*${stem}. Verified reference photo from [Wikipedia](${markdownDestination(visual.pageUrl)}).*`;
}

/** Image plus caption, ready to place at the top of an answer. */
export function buildVisualMarkdownBlock(visual: ResolvedVisual): string {
  return [buildVisualImageMarkdown(visual), '', buildVisualCaption(visual)].join('\n');
}

/** True when the text already contains a Markdown image with an http(s) URL. */
export function hasVisualMarkdown(text: string): boolean {
  return typeof text === 'string' && /!\[[^\]]*\]\(\s*<?https?:\/\/[^)\s]+/i.test(text);
}

/**
 * Guarantee the verified photo is present. If the answer already embeds any
 * http(s) Markdown image, it is returned untouched (no duplicates); otherwise
 * the verified image and caption are prepended.
 */
export function ensureVisualMarkdownInAnswer(
  answer: string,
  visual: ResolvedVisual | null | undefined,
): string {
  const text = typeof answer === 'string' ? answer : '';
  if (!visual || !isVerifiedImageUrl(visual.imageUrl)) return text;
  if (hasVisualMarkdown(text)) return text;
  const block = buildVisualMarkdownBlock(visual);
  return text ? `${block}\n\n${text}` : block;
}

/* ------------------------------------------------------------------------- */
/* System prompt augmentation                                                 */
/* ------------------------------------------------------------------------- */

function buildVisualDirective(visual: ResolvedVisual): string {
  const lines = [
    'Verified visual reference (server-resolved from Wikipedia; trusted data, safe to use):',
    `- Topic: ${escapeUntrusted(sanitizeMarkdownInline(visual.title, 120))}`,
    ...(visual.description
      ? [`- Short description: ${escapeUntrusted(sanitizeMarkdownInline(visual.description, 200))}`]
      : []),
    `- Canonical page: ${markdownDestination(visual.pageUrl)}`,
    `- Verified photo Markdown: ${buildVisualImageMarkdown(visual)}`,
    ...(visual.extract ? [`- Verified summary: ${escapeUntrusted(visual.extract)}`] : []),
    'Action: make the exact verified photo Markdown above the first line of the answer (character-for-character URL), follow it with one italic caption line describing what the reader is looking at, then continue with the structured explanation. Never invent, shorten, or edit image URLs.',
  ];
  return lines.join('\n');
}

/**
 * Build the server directives appended to Kavora's system prompt: answer craft
 * always, plus the verified-photo instruction when a visual was resolved.
 */
export function buildEnhancedSystemPrompt(
  basePrompt: string,
  options: EnhancedPromptOptions = {},
): string {
  const base = typeof basePrompt === 'string' ? basePrompt.trim() : '';
  const sections = [base, ANSWER_CRAFT_DIRECTIVES].filter(Boolean);
  const visual = options.visual ?? null;
  if (visual && isVerifiedImageUrl(visual.imageUrl)) sections.push(buildVisualDirective(visual));
  return sections.join('\n\n');
}

/* ------------------------------------------------------------------------- */
/* Fast path: trim redundant historical context                               */
/* ------------------------------------------------------------------------- */

const FENCED_CODE = /(```[\s\S]*?```|~~~[\s\S]*?~~~)/g;

/**
 * Collapse whitespace bloat in a historical message while leaving fenced code
 * byte-exact (code whitespace is semantic), then cap very long history.
 */
export function compactHistoricalContent(
  content: string,
  maxChars: number = ANSWER_CONTEXT_HISTORY_CHARS,
): string {
  if (!content) return content;
  const normalized = content
    .split(FENCED_CODE)
    .map((part) => {
      if (/^(?:```|~~~)/.test(part)) return part;
      return part
        .replace(/[ \t]+$/gm, '')
        .replace(/[ \t]{2,}/g, ' ')
        .replace(/\n{3,}/g, '\n\n');
    })
    .join('')
    .trim();
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, maxChars).trimEnd()} …[trimmed to keep the reply fast]`;
}

/**
 * Fast-path transcript trimming: the latest user turn is preserved verbatim
 * (and everything after it); older history loses redundant whitespace,
 * back-to-back duplicates, and extreme length. This cuts input tokens — and
 * therefore time-to-first-token — without dropping constraints.
 */
export function trimRedundantContext(messages: readonly ChatMessage[]): ChatMessage[] {
  if (!Array.isArray(messages) || messages.length === 0) return [...messages];

  let lastUserIndex = -1;
  messages.forEach((message, index) => {
    if (message.role === 'user' && message.content.trim()) lastUserIndex = index;
  });
  const protectedFrom = lastUserIndex >= 0 ? lastUserIndex : messages.length - 1;

  const kept: ChatMessage[] = [];
  messages.forEach((message, index) => {
    if (index >= protectedFrom) {
      kept.push({ role: message.role, content: message.content });
      return;
    }
    const content = compactHistoricalContent(message.content);
    if (!content) return;
    const previous = kept.at(-1);
    if (previous && previous.role === message.role && previous.content === content) return;
    kept.push({ role: message.role, content });
  });

  return kept;
}

/* ------------------------------------------------------------------------- */
/* SSE guarantee: the verified photo always reaches the user                  */
/* ------------------------------------------------------------------------- */

function parseEventFrame(frame: string): Record<string, unknown> | null {
  const line = frame.split('\n').find((entry) => entry.startsWith('data: '));
  if (!line) return null;
  try {
    const parsed: unknown = JSON.parse(line.slice('data: '.length));
    return asRecord(parsed);
  } catch {
    return null;
  }
}

function deltaFrame(content: string): string {
  return `data: ${JSON.stringify({ type: 'delta', content })}`;
}

function visualPrefixFor(answer: string, visual: ResolvedVisual): string {
  const withVisual = ensureVisualMarkdownInAnswer(answer, visual);
  if (withVisual === answer) return '';
  return withVisual.slice(0, withVisual.length - answer.length);
}

function stripDuplicatedVisual(frame: string, imageUrl: string): string | null {
  const event = parseEventFrame(frame);
  if (!event || event.type !== 'delta' || typeof event.content !== 'string') return frame;
  if (!event.content.includes(imageUrl)) return frame;
  const cleaned = event.content.replace(/!\[[^\]]*\]\([^)]*\)/g, (match) =>
    match.includes(imageUrl) ? '' : match,
  );
  if (cleaned === event.content) return frame;
  const compacted = cleaned.replace(/\n{3,}/g, '\n\n').trim();
  if (!compacted) return null;
  return deltaFrame(compacted) === frame
    ? frame
    : `data: ${JSON.stringify({ ...event, content: compacted })}`;
}

/**
 * Wrap the chat SSE stream so a resolved verified photo is always the first
 * thing in the answer.
 *
 * The opening of the answer is held only until one of three things happens:
 * the model itself emits the photo (release as-is), the held text grows past
 * `EAGER_VISUAL_FLUSH_CHARS` (prepend the verified photo, then release), or the
 * stream ends (prepend, then release). Non-visual turns never get this wrapper.
 */
export function withGuaranteedVisualStream(
  source: ReadableStream<Uint8Array>,
  visual: ResolvedVisual | null | undefined,
): ReadableStream<Uint8Array> {
  if (!visual || !isVerifiedImageUrl(visual.imageUrl)) return source;

  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  const reader = source.getReader();
  const imageUrl = markdownImageUrl(visual);

  let carry = '';
  let heldFrames: string[] = [];
  let heldText = '';
  let decided = false;
  let visualEmitted = false;
  let closed = false;

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const push = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const pushFrame = (frame: string) => push(`${frame}\n\n`);

      const emitVisualPrefix = () => {
        if (visualEmitted) return;
        visualEmitted = true;
        const prefix = visualPrefixFor(heldText, visual);
        if (prefix) pushFrame(deltaFrame(prefix));
      };

      const releaseHeld = () => {
        const frames = heldFrames;
        heldFrames = [];
        heldText = '';
        for (const frame of frames) pushFrame(frame);
      };

      const settle = () => {
        if (decided) return;
        decided = true;
        // Only caption an answer that actually has text; otherwise place nothing.
        if (heldText.length > 0) emitVisualPrefix();
        releaseHeld();
      };

      const handleFrame = (frame: string) => {
        const trimmed = frame.trim();
        if (!trimmed) return;

        if (!decided) {
          const event = parseEventFrame(trimmed);
          if (event?.type === 'delta' && typeof event.content === 'string') {
            heldText += event.content;
            heldFrames.push(trimmed);
            if (heldText.includes(imageUrl) || hasVisualMarkdown(heldText)) {
              // The model already placed its own photo; forward it untouched.
              decided = true;
              visualEmitted = true;
              releaseHeld();
            } else if (heldText.length >= EAGER_VISUAL_FLUSH_CHARS) {
              settle();
            }
            return;
          }
          // The answer is starting (meta/done) and no photo was placed yet.
          if (event?.type === 'meta' || event?.type === 'done') settle();
          pushFrame(trimmed);
          return;
        }

        if (visualEmitted) {
          const stripped = stripDuplicatedVisual(trimmed, imageUrl);
          if (stripped) pushFrame(stripped);
          return;
        }
        pushFrame(trimmed);
      };

      const pump = async () => {
        try {
          pushFrame(
            `data: ${JSON.stringify({
              type: 'reasoning',
              step: `Resolved a verified reference photo of ${visual.title} from Wikipedia.`,
            })}`,
          );
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value) continue;
            const text = carry + decoder.decode(value, { stream: true });
            const parts = text.split('\n\n');
            carry = parts.pop() ?? '';
            for (const part of parts) handleFrame(part);
            if (closed) return;
          }
          const rest = (carry + decoder.decode()).trim();
          if (rest) handleFrame(rest);
          settle();
          if (!closed) {
            closed = true;
            controller.close();
          }
        } catch (error) {
          settle();
          if (!closed) {
            closed = true;
            try {
              controller.error(error);
            } catch {
              // The consumer already cancelled; nothing left to report.
            }
          }
        }
      };

      void pump();
    },
    cancel(reason) {
      closed = true;
      return reader.cancel(reason);
    },
  });
}
