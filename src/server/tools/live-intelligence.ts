import { AI_TIMEOUTS, createTimeoutSignal } from '@/lib/ai/timeouts';

export const LIVE_INTELLIGENCE_TIMEOUT_MS = AI_TIMEOUTS.tools.liveIntelligence;
const LIVE_CACHE_MAX_ENTRIES = 64;
const LIVE_CACHE_TTL_MS = 5 * 60_000;

export interface LiveIntelligenceSource {
  title: string;
  summary: string;
  url: string;
  provider: 'wikipedia-rest' | 'technical-synthesis-fallback';
  retrievedAt: string;
  confidence: number;
}

export interface LiveIntelligenceResult {
  query: string;
  normalizedTopic: string;
  mode: 'live-public-api' | 'offline-fallback';
  latencyMs: number;
  sources: LiveIntelligenceSource[];
  synthesizedContext: string;
}

export interface LiveIntelligenceOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  offlineOnly?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => number;
  useCache?: boolean;
}

const liveIntelligenceCache = new Map<
  string,
  { expiresAt: number; result: LiveIntelligenceResult }
>();

export function clearLiveIntelligenceCache(): void {
  liveIntelligenceCache.clear();
}

function isTestRuntimeEnv(): boolean {
  try {
    if (typeof process === 'undefined' || !process.env) return false;
    return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
  } catch {
    return false;
  }
}

interface CuratedReferenceTopic {
  canonicalTitle: string;
  keywords: readonly string[];
  url: string;
  summary: string;
  keyNotes: string;
}

const CURATED_FALLBACK_TOPICS: readonly CuratedReferenceTopic[] = [
  {
    canonicalTitle: 'Raft (algorithm)',
    keywords: ['raft', 'leader election', 'log replication', 'consensus', 'paxos', 'quorum'],
    url: 'https://en.wikipedia.org/wiki/Raft_(algorithm)',
    summary:
      'Raft is a distributed consensus algorithm designed for understandability and fault-tolerant state machine replication. It decomposes consensus into leader election, log replication, and safety invariants across a majority quorum of nodes.',
    keyNotes:
      'A cluster of 2f + 1 nodes tolerates f crash failures. Entries are committed only after replication to a majority in the current leader term, preventing split-brain writes.',
  },
  {
    canonicalTitle: 'CAP theorem',
    keywords: [
      'cap theorem',
      'pacelc',
      'linearizability',
      'eventual consistency',
      'partition tolerance',
    ],
    url: 'https://en.wikipedia.org/wiki/CAP_theorem',
    summary:
      'The CAP theorem states that in the presence of a network partition (P), a distributed data store must trade off between linearizable consistency (C) and total availability (A) for every request.',
    keyNotes:
      'PACELC extends CAP by noting that even without partitions (E), distributed systems trade off replication latency (L) against read/write consistency (C).',
  },
  {
    canonicalTitle: 'Transformer (deep learning architecture)',
    keywords: [
      'transformer',
      'self-attention',
      'kv cache',
      'attention mechanism',
      'large language model',
      'llm',
    ],
    url: 'https://en.wikipedia.org/wiki/Transformer_(deep_learning_architecture)',
    summary:
      'The Transformer is a deep learning architecture built on multi-head scaled dot-product attention rather than recurrence, enabling parallel sequence training and long-range contextual dependencies.',
    keyNotes:
      'Autoregressive inference caches prior Key/Value tensors (KV-cache) to reduce per-token generation complexity from quadratic to linear in sequence length, trading memory bandwidth for compute.',
  },
  {
    canonicalTitle: 'ReAct (Reasoning and Acting)',
    keywords: ['react', 'tool calling', 'agentic', 'function calling', 'agent loop'],
    url: 'https://en.wikipedia.org/wiki/Intelligent_agent',
    summary:
      'ReAct (Reasoning and Acting) interleaves explicit reasoning traces with external tool invocations and environment observations, grounding model synthesis in verifiable computation and retrieved facts.',
    keyNotes:
      'Production ReAct loops enforce strict input schema validation, bounded iteration counts, deterministic calculators/analyzers, and per-tool timeouts to prevent runaway execution.',
  },
  {
    canonicalTitle: 'Server-sent events',
    keywords: ['server-sent events', 'sse', 'eventstream', 'text/event-stream'],
    url: 'https://en.wikipedia.org/wiki/Server-sent_events',
    summary:
      'Server-Sent Events (SSE) is a standard HTTP streaming technology enabling servers to push UTF-8 text frames to clients over a single long-lived connection using the text/event-stream media type.',
    keyNotes:
      'SSE works natively over HTTP/1.1 and HTTP/2, supports automatic Last-Event-ID reconnection, and requires disabling reverse-proxy response buffering (X-Accel-Buffering: no).',
  },
  {
    canonicalTitle: 'Multiversion concurrency control',
    keywords: ['mvcc', 'postgresql', 'acid', 'isolation level', 'serializable', 'wal', 'b-tree'],
    url: 'https://en.wikipedia.org/wiki/Multiversion_concurrency_control',
    summary:
      'Multiversion Concurrency Control (MVCC) provides snapshot isolation in relational databases such as PostgreSQL by maintaining immutable tuple versions rather than blocking readers behind writers.',
    keyNotes:
      'Writers append new row versions tagged with transaction IDs while background vacuum processes reclaim dead tuples once no active snapshot can observe them.',
  },
  {
    canonicalTitle: 'Rate limiting',
    keywords: [
      'rate limit',
      'token bucket',
      'leaky bucket',
      'sliding window',
      'throttling',
      'backpressure',
    ],
    url: 'https://en.wikipedia.org/wiki/Rate_limiting',
    summary:
      'Rate limiting controls request throughput across clients or services to prevent resource exhaustion, noisy-neighbor degradation, and cascading upstream failures.',
    keyNotes:
      'Token-bucket permits bounded bursts while enforcing long-term average rate; sliding-window counters eliminate boundary-burst spikes at lower memory cost than full timestamp logs.',
  },
  {
    canonicalTitle: 'WebAssembly',
    keywords: ['webassembly', 'wasm', 'wasi', 'linear memory', 'sandbox'],
    url: 'https://en.wikipedia.org/wiki/WebAssembly',
    summary:
      'WebAssembly (Wasm) is a portable binary instruction format for a stack-based virtual machine, providing near-native execution speed inside capability-based memory-safe sandboxes across browsers and servers.',
    keyNotes:
      'WASI extends WebAssembly with explicit capability-scoped host system interfaces for deterministic edge and plugin execution.',
  },
  {
    canonicalTitle: 'Kubernetes',
    keywords: ['kubernetes', 'k8s', 'pod', 'control plane', 'etcd', 'container orchestration'],
    url: 'https://en.wikipedia.org/wiki/Kubernetes',
    summary:
      'Kubernetes is a declarative container orchestration system that reconciles desired cluster state stored in etcd through control-plane controllers, schedulers, and node-level kubelet agents.',
    keyNotes:
      'Resource requests govern scheduling bin-packing while limits enforce cgroup CPU throttling and OOM termination boundaries.',
  },
  {
    canonicalTitle: 'Transport Layer Security',
    keywords: ['tls', 'https', 'mtls', 'oauth', 'jwt', 'zero trust', 'encryption'],
    url: 'https://en.wikipedia.org/wiki/Transport_Layer_Security',
    summary:
      'Transport Layer Security (TLS) is a cryptographic protocol providing confidentiality, message integrity (AEAD), and X.509 endpoint authentication over untrusted networks.',
    keyNotes:
      'TLS 1.3 mandates ephemeral Diffie-Hellman key exchange for forward secrecy and completes the handshake in a single round-trip (1-RTT).',
  },
  {
    canonicalTitle: 'Photosynthesis',
    keywords: [
      'photosynthesis',
      'chlorophyll',
      'calvin cycle',
      'light reaction',
      'why are plants green',
      'why do plants',
    ],
    url: 'https://en.wikipedia.org/wiki/Photosynthesis',
    summary:
      'Photosynthesis converts light energy into chemical energy in plants, algae, and some bacteria. Light-dependent reactions split water and release oxygen while producing ATP and NADPH, and the Calvin cycle then fixes carbon dioxide into sugars.',
    keyNotes:
      'Overall equation in plain text: 6 CO2 + 6 H2O + light -> C6H12O6 + 6 O2. Chlorophyll absorbs mainly red and blue light and reflects green, which is why leaves look green.',
  },
  {
    canonicalTitle: 'Scientific method',
    keywords: [
      'scientific method',
      'hypothesis',
      'control group',
      'peer review',
      'falsifiable',
      'experimental design',
      'replication',
    ],
    url: 'https://en.wikipedia.org/wiki/Scientific_method',
    summary:
      'The scientific method builds reliable knowledge by formulating falsifiable hypotheses, testing them with controlled experiments and statistical analysis, and subjecting results to peer review and independent replication.',
    keyNotes:
      'Control groups and randomization isolate the variable under test from confounders. Correlation does not imply causation, and a single study is weaker than a replicated, peer-reviewed body of evidence.',
  },
  {
    canonicalTitle: 'Plate tectonics',
    keywords: [
      'plate tectonics',
      'continental drift',
      'earthquake',
      'volcano',
      'subduction',
      'seafloor spreading',
      'ring of fire',
    ],
    url: 'https://en.wikipedia.org/wiki/Plate_tectonics',
    summary:
      "Plate tectonics describes Earth's rigid lithosphere as moving plates over the ductile mantle. Interactions at divergent, convergent, and transform boundaries produce earthquakes, volcanoes, and mountain building.",
    keyNotes:
      'Most earthquakes and volcanoes concentrate along plate boundaries, especially the Pacific Ring of Fire. The moment magnitude scale is logarithmic in energy: each whole step up releases about 32 times more energy.',
  },
  {
    canonicalTitle: 'World War II',
    keywords: [
      'world war ii',
      'world war 2',
      'wwii',
      'ww2',
      'second world war',
      'allies',
      'axis powers',
      'holocaust',
    ],
    url: 'https://en.wikipedia.org/wiki/World_War_II',
    summary:
      'World War II (1939-1945) was a global conflict between the Allied powers, including the United Kingdom, the Soviet Union, the United States, and China, and the Axis powers of Nazi Germany, Imperial Japan, and Fascist Italy. It ended in Allied victory and the founding of the United Nations.',
    keyNotes:
      "The European war began with the German invasion of Poland in September 1939 and ended with Germany's surrender in May 1945; the Pacific war ended in September 1945. The Holocaust murdered six million Jews and millions of other victims; the Nuremberg Trials prosecuted leading Nazi officials for crimes against humanity.",
  },
  {
    canonicalTitle: 'Industrial Revolution',
    keywords: [
      'industrial revolution',
      'steam engine',
      'factory system',
      'textile industry',
      'steam power',
      'railway',
    ],
    url: 'https://en.wikipedia.org/wiki/Industrial_Revolution',
    summary:
      'The Industrial Revolution began in Britain in the late eighteenth century, mechanizing textile production, harnessing steam power, and shifting economies from agrarian workshops to factory-based industrial manufacturing.',
    keyNotes:
      'Key drivers included cheap coal and iron, agricultural improvements that freed labor, and patent protection for inventions. Steam power decoupled industry from water sites and enabled railways and steamships.',
  },
  {
    canonicalTitle: 'French Revolution',
    keywords: [
      'french revolution',
      'bastille',
      'reign of terror',
      '1789',
      'napoleon bonaparte',
      'estates general',
    ],
    url: 'https://en.wikipedia.org/wiki/French_Revolution',
    summary:
      "The French Revolution (1789-1799) transformed France from an absolute monarchy into a republic through fiscal crisis, popular uprising, and radical political change, before ending with Napoleon Bonaparte's rise to power.",
    keyNotes:
      'The storming of the Bastille on 14 July 1789 is the symbolic start. The Revolution produced the Declaration of the Rights of Man and of the Citizen and the metric system, and its radical phase included the Reign of Terror of 1793-1794.',
  },
  {
    canonicalTitle: "Newton's laws of motion",
    keywords: [
      'newton',
      'laws of motion',
      'f equals ma',
      'classical mechanics',
      'gravity',
      'law of inertia',
    ],
    url: 'https://en.wikipedia.org/wiki/Newton%27s_laws_of_motion',
    summary:
      "Newton's three laws of motion (1687) are the foundation of classical mechanics: an object keeps its velocity unless acted on by a net force, net force equals mass times acceleration (F = m a), and every action has an equal and opposite reaction.",
    keyNotes:
      'These laws are excellent approximations at everyday speeds and scales; relativistic mechanics replaces them near the speed of light, and quantum mechanics replaces them at atomic scales.',
  },
  {
    canonicalTitle: 'Water cycle',
    keywords: [
      'water cycle',
      'evaporation',
      'condensation',
      'precipitation',
      'groundwater',
      'transpiration',
    ],
    url: 'https://en.wikipedia.org/wiki/Water_cycle',
    summary:
      'The water cycle moves water continuously through evaporation from oceans and land, condensation into clouds, precipitation as rain or snow, and return via rivers, groundwater, and runoff.',
    keyNotes:
      "About 97 percent of Earth's water is saline ocean water; most fresh water is locked in ice caps and glaciers, so only a small fraction is readily available liquid fresh water.",
  },
  {
    canonicalTitle: 'Renaissance',
    keywords: [
      'renaissance',
      'humanism',
      'leonardo da vinci',
      'michelangelo',
      'printing press',
      'medici',
    ],
    url: 'https://en.wikipedia.org/wiki/Renaissance',
    summary:
      'The Renaissance was a cultural and intellectual movement spanning roughly the fourteenth to seventeenth centuries that revived classical learning, advanced art and science through humanism, and spread faster with the printing press.',
    keyNotes:
      'Beginning in Italian city-states such as Florence, it produced figures like Leonardo da Vinci and Michelangelo and shifted European culture toward observation, perspective in art, and classical texts.',
  },
  {
    canonicalTitle: 'Machine learning',
    keywords: [
      'machine learning',
      'supervised learning',
      'unsupervised learning',
      'training data',
      'overfitting',
      'neural network',
    ],
    url: 'https://en.wikipedia.org/wiki/Machine_learning',
    summary:
      'Machine learning is a field of computer science in which algorithms learn patterns from data to make predictions or decisions, rather than following only explicitly programmed rules.',
    keyNotes:
      'Supervised learning trains on labeled examples; unsupervised learning finds structure in unlabeled data. Overfitting occurs when a model memorizes training data and fails to generalize; regularization, more data, and held-out evaluation combat it.',
  },
  {
    canonicalTitle: 'Why the sky is blue',
    keywords: [
      'why is the sky',
      'sky blue',
      'rayleigh scattering',
      'blue sky',
      'why is the sky blue',
    ],
    url: 'https://en.wikipedia.org/wiki/Diffuse_sky_radiation',
    summary:
      'The sky is blue because molecules in the atmosphere scatter short-wavelength blue sunlight far more strongly than long-wavelength red light, and that scattered blue light reaches your eyes from every direction.',
    keyNotes:
      'This wavelength dependence is Rayleigh scattering, roughly proportional to 1 / wavelength^4. Sunsets look red because sunlight travels through more atmosphere, so most blue light is scattered away before it reaches you.',
  },
];

function cleanInput(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripArticle(value: string): string {
  return value.replace(/^(?:the\s+|an?\s+)/i, '').trim();
}

function capitalizeFirst(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

interface ComparisonSubjectPair {
  left: string;
  right: string;
}

const COMPARISON_DIFFERENCE_PATTERN =
  /^(?:what(?:'s| is| are)?\s+)?(?:the\s+)?(?:main\s+)?difference between\s+(.+?)\s+and\s+(.+)$/i;
const COMPARISON_COMPARE_PATTERN = /^compare\s+(.+?)\s+(?:and|with|to|vs\.?|versus)\s+(.+)$/i;
const COMPARISON_VS_PATTERN = /^(.+?)\s+(?:vs\.?|versus)\s+(.+)$/i;

/**
 * Recognize comparison questions ("X vs Y", "difference between X and Y",
 * "compare X and Y") so retrieval can ground both subjects instead of one.
 */
function parseComparisonTopic(text: string): ComparisonSubjectPair | undefined {
  const cleaned = cleanInput(text)
    .replace(/[?!.]+$/g, '')
    .trim();
  if (!cleaned) return undefined;

  const match =
    COMPARISON_DIFFERENCE_PATTERN.exec(cleaned) ??
    COMPARISON_COMPARE_PATTERN.exec(cleaned) ??
    COMPARISON_VS_PATTERN.exec(cleaned);
  if (!match?.[1] || !match?.[2]) return undefined;

  const left = stripArticle(match[1].trim());
  const right = stripArticle(match[2].trim());
  if (!left || !right || left.toLowerCase() === right.toLowerCase()) return undefined;
  return { left, right };
}

const QUESTION_PREFIX_PATTERN =
  /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:(?:what|who|when|where|why|how)(?:'s|\s+(?:is|are|was|were|did|do|does))\s+|define\s+|definition\s+of\s+|meaning\s+of\s+|explain\s+|describe\s+|research\s+|investigate\s+|tell\s+me\s+about\s+|give\s+(?:me\s+)?an?\s+overview\s+of\s+|do\s+you\s+know\s+(?:about\s+)?)/i;

const SEARCH_PREFIX_PATTERN =
  /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search\s+(?:live\s+intelligence\s+)?(?:for|on|about)\s+|look\s+up\s+|find\s+out\s+about\s+|google\s+)/i;

const PREFIX_PATTERNS = [SEARCH_PREFIX_PATTERN, QUESTION_PREFIX_PATTERN];

const TRAILING_QUESTION_PREDICATE_PATTERN =
  /\s+(?:begin|began|start|started|end|ended|happen|happened|occur|occurred|fall|fell|collapse|collapsed|decline|declined|rise|rose|take place|come about|win|won|lose|lost)\s*$/i;

/** Extract a concise encyclopedia/documentation lookup topic from a conversational prompt. */
export function extractResearchTopic(rawQuery: string): string {
  let text = cleanInput(rawQuery);
  if (!text) return 'General knowledge';

  // Take the primary clause if multi-sentence.
  const firstSentence = text.split(/(?<=[.?!])\s+/)[0] ?? text;
  text = firstSentence.replace(/[?!.]+$/g, '').trim();
  if (!text) return 'General knowledge';

  // Comparisons normalize to "X vs Y" so retrieval can ground both subjects.
  const comparison = parseComparisonTopic(text);
  if (comparison) {
    return `${capitalizeFirst(comparison.left)} vs ${comparison.right}`.slice(0, 140).trim();
  }

  const isTimeOrCauseQuestion = /^(?:when|why|how)\b/i.test(text);

  // Strip conversational and question prefixes until stable ("what is the meaning of X").
  for (let pass = 0; pass < 3; pass += 1) {
    const before = text;
    for (const pattern of PREFIX_PATTERNS) {
      text = text.replace(pattern, '').trim();
    }
    text = text.replace(/^(?:the\s+|an?\s+)/i, '').trim();
    if (text === before) break;
  }

  if (isTimeOrCauseQuestion) {
    text = text.replace(TRAILING_QUESTION_PREDICATE_PATTERN, '').trim();
  }

  // Trim trailing conversational clauses like "and how does it work" or "work in production".
  text = text
    .replace(/\s+(?:and\s+(?:how|why|what|when|compare|explain)\b[\s\S]*)$/i, '')
    .replace(/\s+work(?:\s+in\s+[\w\s-]+)?$/i, '')
    .replace(/^(?:the\s+|an?\s+)/i, '')
    .trim();

  if (!text) {
    text = cleanInput(rawQuery).slice(0, 120);
  }

  return text.slice(0, 140).trim();
}

function toWikipediaSlug(topic: string): string {
  const normalized = topic.replace(/\s+/g, '_');
  if (!normalized) return 'General_knowledge';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scoreCuratedTopic(haystack: string, candidate: CuratedReferenceTopic): number {
  let score = 0;
  if (haystack.includes(candidate.canonicalTitle.toLowerCase())) {
    score += 6;
  }
  for (const keyword of candidate.keywords) {
    if (haystack.includes(keyword)) {
      score += keyword.includes(' ') ? 4 : 2;
    }
  }
  return score;
}

function bestCuratedTopic(haystack: string): CuratedReferenceTopic | undefined {
  let bestTopic: CuratedReferenceTopic | undefined;
  let bestScore = 0;
  for (const candidate of CURATED_FALLBACK_TOPICS) {
    const score = scoreCuratedTopic(haystack, candidate);
    if (score > bestScore) {
      bestScore = score;
      bestTopic = candidate;
    }
  }
  return bestScore > 0 ? bestTopic : undefined;
}

function curatedSource(
  topic: CuratedReferenceTopic,
  retrievedAt: string,
  confidence: number,
): LiveIntelligenceSource {
  const synthesizedContext = `${topic.summary} ${topic.keyNotes}`;
  return {
    title: topic.canonicalTitle,
    summary: synthesizedContext,
    url: topic.url,
    provider: 'technical-synthesis-fallback',
    retrievedAt,
    confidence,
  };
}

function buildFallbackIntelligence(
  query: string,
  normalizedTopic: string,
  latencyMs: number,
  retrievedAt: string,
): LiveIntelligenceResult {
  const haystack = `${query} ${normalizedTopic}`.toLowerCase();
  const comparison = parseComparisonTopic(normalizedTopic) ?? parseComparisonTopic(query);

  if (comparison) {
    const sources: LiveIntelligenceSource[] = [];
    const seen = new Set<string>();
    for (const side of [comparison.left, comparison.right]) {
      const match = bestCuratedTopic(`${side} ${query}`.toLowerCase());
      if (match && !seen.has(match.canonicalTitle)) {
        seen.add(match.canonicalTitle);
        sources.push(curatedSource(match, retrievedAt, 0.86));
      }
    }
    if (sources.length > 0) {
      return {
        query,
        normalizedTopic,
        mode: 'offline-fallback',
        latencyMs,
        sources,
        synthesizedContext: sources.map((source) => source.summary).join('\n\n'),
      };
    }
  } else {
    const bestTopic = bestCuratedTopic(haystack);
    if (bestTopic) {
      const source = curatedSource(bestTopic, retrievedAt, 0.86);
      return {
        query,
        normalizedTopic: bestTopic.canonicalTitle,
        mode: 'offline-fallback',
        latencyMs,
        sources: [source],
        synthesizedContext: source.summary,
      };
    }
  }

  // Nothing verified was retrieved: say so plainly instead of inventing a citation.
  const genericSummary =
    `No verified encyclopedia summary was retrieved for "${normalizedTopic}", so this topic is unverified. ` +
    'Do not present specific figures, dates, or quotations about it as established facts. ' +
    `Useful next step: search the web for current sources on "${normalizedTopic}", or ask for web search to be enabled for this turn.`;

  return {
    query,
    normalizedTopic,
    mode: 'offline-fallback',
    latencyMs,
    sources: [
      {
        title: `Unverified topic: ${normalizedTopic}`,
        summary: genericSummary,
        url: `https://en.wikipedia.org/w/index.php?search=${encodeURIComponent(normalizedTopic)}`,
        provider: 'technical-synthesis-fallback',
        retrievedAt,
        confidence: 0.2,
      },
    ],
    synthesizedContext: genericSummary,
  };
}

interface FetchedSummary {
  title: string;
  description?: string;
  extract: string;
  url: string;
  /** True when the page is a disambiguation page, whose extract is less precise. */
  disambiguation?: boolean;
}

type SummaryAttempt = FetchedSummary | 'not-found' | undefined;

function simplifyCompoundTopic(subject: string): string | undefined {
  const trimmed = subject.trim();
  const match = /^(.+?)\s+and\s+(.+)$/i.exec(trimmed);
  if (!match?.[1]) return undefined;
  const simplified = stripArticle(match[1].trim());
  return simplified.length >= 2 && simplified.toLowerCase() !== trimmed.toLowerCase()
    ? simplified
    : undefined;
}

async function fetchSummaryAttempt(
  topic: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<SummaryAttempt> {
  const endpoint = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(
    toWikipediaSlug(topic),
  )}`;
  try {
    const response = await fetcher(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Api-User-Agent': 'KavoraServerEngine/1.0 (https://kavora.local)',
      },
      redirect: 'follow',
      cache: 'no-store',
      signal,
    });

    if (!response) return undefined;
    if (response.status === 404) return 'not-found';
    if (!response.ok) return undefined;

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      return undefined;
    }
    if (!isRecord(payload)) return undefined;

    const extract = typeof payload.extract === 'string' ? cleanInput(payload.extract) : '';
    if (!extract || payload.type === 'https://mediawiki.org/wiki/HyperSwitch/errors/not_found') {
      return 'not-found';
    }

    const title =
      typeof payload.title === 'string' && payload.title.trim() ? cleanInput(payload.title) : topic;
    const description =
      typeof payload.description === 'string' && payload.description.trim()
        ? cleanInput(payload.description)
        : undefined;

    let pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(toWikipediaSlug(topic))}`;
    if (isRecord(payload.content_urls) && isRecord(payload.content_urls.desktop)) {
      const candidateUrl = payload.content_urls.desktop.page;
      if (typeof candidateUrl === 'string' && /^https?:\/\//i.test(candidateUrl)) {
        pageUrl = candidateUrl;
      }
    }

    return {
      title,
      description,
      extract,
      url: pageUrl,
      ...(payload.type === 'disambiguation' ? { disambiguation: true } : {}),
    };
  } catch {
    return undefined;
  }
}

/**
 * Fetch one encyclopedia summary for a subject. When Wikipedia reports the page
 * does not exist for a compound topic like "X and Y", retry once with "X" only.
 * Network failures never retry, so a dead network costs a single request.
 */
async function fetchSummarySource(
  subject: string,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<FetchedSummary | undefined> {
  const primary = await fetchSummaryAttempt(subject, fetcher, signal);
  if (primary !== 'not-found') return primary;

  const simplified = simplifyCompoundTopic(subject);
  if (!simplified) return undefined;

  const retry = await fetchSummaryAttempt(simplified, fetcher, signal);
  return retry !== 'not-found' ? retry : undefined;
}

/**
 * Resilient server-side live public intelligence fetcher.
 * Queries Wikipedia's keyless REST v1 Summary API with a strict 3000ms AbortSignal timeout
 * and falls back deterministically when offline, firewalled, or rate-limited.
 * Comparison questions ("X vs Y") ground both subjects within the same timeout budget.
 */
export async function fetchLiveIntelligence(
  rawQuery: string,
  options: LiveIntelligenceOptions = {},
): Promise<LiveIntelligenceResult> {
  const now = options.now ?? (() => performance.now());
  const startedAt = now();
  const query = cleanInput(rawQuery);
  const normalizedTopic = extractResearchTopic(query);
  const retrievedAt = new Date().toISOString();

  const elapsedMs = () => Number(Math.max(0, now() - startedAt).toFixed(2));

  if (!query || options.offlineOnly) {
    return buildFallbackIntelligence(
      query || 'Technical inquiry',
      normalizedTopic,
      elapsedMs(),
      retrievedAt,
    );
  }

  if (options.signal?.aborted) {
    throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
  }

  const slug = toWikipediaSlug(normalizedTopic);
  const cacheEnabled =
    options.useCache ?? (!options.offlineOnly && !options.fetchImpl && !isTestRuntimeEnv());
  const cacheKey = slug.toLowerCase();
  const wallNow = Date.now();
  if (cacheEnabled) {
    const cached = liveIntelligenceCache.get(cacheKey);
    if (cached && cached.expiresAt > wallNow) {
      liveIntelligenceCache.delete(cacheKey);
      liveIntelligenceCache.set(cacheKey, cached);
      return {
        ...cached.result,
        query,
        latencyMs: elapsedMs(),
      };
    }
    if (cached) liveIntelligenceCache.delete(cacheKey);
  }

  const timeoutMs = Math.min(
    10_000,
    Math.max(50, options.timeoutMs ?? LIVE_INTELLIGENCE_TIMEOUT_MS),
  );
  const fetcher = options.fetchImpl ?? globalThis.fetch;

  if (typeof fetcher !== 'function') {
    return buildFallbackIntelligence(query, normalizedTopic, elapsedMs(), retrievedAt);
  }

  const timeoutSignal = createTimeoutSignal('tools.live-intelligence', timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const comparison = parseComparisonTopic(normalizedTopic);
  const subjects = comparison ? [comparison.left, comparison.right] : [normalizedTopic];

  const fetchedSummaries = await Promise.all(
    subjects.map((subject) => fetchSummarySource(subject, fetcher, combinedSignal)),
  );

  const found = fetchedSummaries
    .map((summary, index) => ({ summary, subject: subjects[index]! }))
    .filter((entry): entry is { summary: FetchedSummary; subject: string } =>
      Boolean(entry.summary),
    );

  if (found.length === 0) {
    return buildFallbackIntelligence(query, normalizedTopic, elapsedMs(), retrievedAt);
  }

  const sources: LiveIntelligenceSource[] = found.map(({ summary }) => ({
    title: summary.title,
    summary: summary.description
      ? `${summary.title} (${summary.description}): ${summary.extract}`
      : summary.extract,
    url: summary.url,
    provider: 'wikipedia-rest',
    retrievedAt,
    confidence: summary.disambiguation ? 0.72 : 0.94,
  }));

  const missingSubjects = subjects.filter(
    (subject) => !found.some((entry) => entry.subject === subject),
  );

  const synthesizedContext = [
    sources.map((source) => source.summary).join('\n\n'),
    ...missingSubjects.map((subject) => `No verified summary was retrieved for "${subject}".`),
  ].join('\n\n');

  const result: LiveIntelligenceResult = {
    query,
    normalizedTopic: comparison ? normalizedTopic : sources[0]!.title,
    mode: 'live-public-api',
    latencyMs: elapsedMs(),
    sources,
    synthesizedContext,
  };

  if (cacheEnabled) {
    if (liveIntelligenceCache.size >= LIVE_CACHE_MAX_ENTRIES) {
      const oldestKey = liveIntelligenceCache.keys().next().value;
      if (oldestKey !== undefined) liveIntelligenceCache.delete(oldestKey);
    }
    liveIntelligenceCache.set(cacheKey, {
      expiresAt: Date.now() + LIVE_CACHE_TTL_MS,
      result,
    });
  }

  return result;
}
