export const LIVE_INTELLIGENCE_TIMEOUT_MS = 3000;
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
  engineeringNotes: string;
}

const CURATED_FALLBACK_TOPICS: readonly CuratedReferenceTopic[] = [
  {
    canonicalTitle: 'Raft (algorithm)',
    keywords: ['raft', 'leader election', 'log replication', 'consensus', 'paxos', 'quorum'],
    url: 'https://en.wikipedia.org/wiki/Raft_(algorithm)',
    summary:
      'Raft is a distributed consensus algorithm designed for understandability and fault-tolerant state machine replication. It decomposes consensus into leader election, log replication, and safety invariants across a majority quorum of nodes.',
    engineeringNotes:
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
    engineeringNotes:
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
    engineeringNotes:
      'Autoregressive inference caches prior Key/Value tensors (KV-cache) to reduce per-token generation complexity from quadratic to linear in sequence length, trading memory bandwidth for compute.',
  },
  {
    canonicalTitle: 'ReAct (Reasoning and Acting)',
    keywords: ['react', 'tool calling', 'agentic', 'function calling', 'agent loop'],
    url: 'https://en.wikipedia.org/wiki/Intelligent_agent',
    summary:
      'ReAct (Reasoning and Acting) interleaves explicit reasoning traces with external tool invocations and environment observations, grounding model synthesis in verifiable computation and retrieved facts.',
    engineeringNotes:
      'Production ReAct loops enforce strict input schema validation, bounded iteration counts, deterministic calculators/analyzers, and per-tool timeouts to prevent runaway execution.',
  },
  {
    canonicalTitle: 'Server-sent events',
    keywords: ['server-sent events', 'sse', 'eventstream', 'text/event-stream'],
    url: 'https://en.wikipedia.org/wiki/Server-sent_events',
    summary:
      'Server-Sent Events (SSE) is a standard HTTP streaming technology enabling servers to push UTF-8 text frames to clients over a single long-lived connection using the text/event-stream media type.',
    engineeringNotes:
      'SSE works natively over HTTP/1.1 and HTTP/2, supports automatic Last-Event-ID reconnection, and requires disabling reverse-proxy response buffering (X-Accel-Buffering: no).',
  },
  {
    canonicalTitle: 'Multiversion concurrency control',
    keywords: ['mvcc', 'postgresql', 'acid', 'isolation level', 'serializable', 'wal', 'b-tree'],
    url: 'https://en.wikipedia.org/wiki/Multiversion_concurrency_control',
    summary:
      'Multiversion Concurrency Control (MVCC) provides snapshot isolation in relational databases such as PostgreSQL by maintaining immutable tuple versions rather than blocking readers behind writers.',
    engineeringNotes:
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
    engineeringNotes:
      'Token-bucket permits bounded bursts while enforcing long-term average rate; sliding-window counters eliminate boundary-burst spikes at lower memory cost than full timestamp logs.',
  },
  {
    canonicalTitle: 'WebAssembly',
    keywords: ['webassembly', 'wasm', 'wasi', 'linear memory', 'sandbox'],
    url: 'https://en.wikipedia.org/wiki/WebAssembly',
    summary:
      'WebAssembly (Wasm) is a portable binary instruction format for a stack-based virtual machine, providing near-native execution speed inside capability-based memory-safe sandboxes across browsers and servers.',
    engineeringNotes:
      'WASI extends WebAssembly with explicit capability-scoped host system interfaces for deterministic edge and plugin execution.',
  },
  {
    canonicalTitle: 'Kubernetes',
    keywords: ['kubernetes', 'k8s', 'pod', 'control plane', 'etcd', 'container orchestration'],
    url: 'https://en.wikipedia.org/wiki/Kubernetes',
    summary:
      'Kubernetes is a declarative container orchestration system that reconciles desired cluster state stored in etcd through control-plane controllers, schedulers, and node-level kubelet agents.',
    engineeringNotes:
      'Resource requests govern scheduling bin-packing while limits enforce cgroup CPU throttling and OOM termination boundaries.',
  },
  {
    canonicalTitle: 'Transport Layer Security',
    keywords: ['tls', 'https', 'mtls', 'oauth', 'jwt', 'zero trust', 'encryption'],
    url: 'https://en.wikipedia.org/wiki/Transport_Layer_Security',
    summary:
      'Transport Layer Security (TLS) is a cryptographic protocol providing confidentiality, message integrity (AEAD), and X.509 endpoint authentication over untrusted networks.',
    engineeringNotes:
      'TLS 1.3 mandates ephemeral Diffie-Hellman key exchange for forward secrecy and completes the handshake in a single round-trip (1-RTT).',
  },
];

function cleanInput(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Extract a concise encyclopedia/documentation lookup topic from a conversational prompt. */
export function extractResearchTopic(rawQuery: string): string {
  let text = cleanInput(rawQuery);
  if (!text) return 'Software engineering';

  // Take the primary clause if multi-sentence.
  const firstSentence = text.split(/(?<=[.?!])\s+/)[0] ?? text;
  text = firstSentence.replace(/[?!.]+$/g, '').trim();

  const prefixPatterns = [
    /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:search\s+(?:live\s+intelligence\s+)?(?:for|on|about)\s+)/i,
    /^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:what\s+(?:is|are)\s+|who\s+(?:is|was)\s+|define\s+|explain\s+|describe\s+|research\s+|investigate\s+|tell\s+me\s+about\s+|give\s+(?:me\s+)?an?\s+overview\s+of\s+)/i,
    /^(?:how\s+(?:does|do)\s+)/i,
    /^(?:the\s+|an?\s+)/i,
  ];

  for (const pattern of prefixPatterns) {
    text = text.replace(pattern, '').trim();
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
  if (!normalized) return 'Software_engineering';
  return normalized.charAt(0).toUpperCase() + normalized.slice(1);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function buildFallbackIntelligence(
  query: string,
  normalizedTopic: string,
  latencyMs: number,
  retrievedAt: string,
): LiveIntelligenceResult {
  const haystack = `${query} ${normalizedTopic}`.toLowerCase();

  let bestTopic: CuratedReferenceTopic | undefined;
  let bestScore = 0;

  for (const candidate of CURATED_FALLBACK_TOPICS) {
    let score = 0;
    if (haystack.includes(candidate.canonicalTitle.toLowerCase())) {
      score += 6;
    }
    for (const keyword of candidate.keywords) {
      if (haystack.includes(keyword)) {
        score += keyword.includes(' ') ? 4 : 2;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestTopic = candidate;
    }
  }

  if (bestTopic && bestScore > 0) {
    const synthesizedContext = `${bestTopic.summary} ${bestTopic.engineeringNotes}`;
    return {
      query,
      normalizedTopic: bestTopic.canonicalTitle,
      mode: 'offline-fallback',
      latencyMs,
      sources: [
        {
          title: bestTopic.canonicalTitle,
          summary: synthesizedContext,
          url: bestTopic.url,
          provider: 'technical-synthesis-fallback',
          retrievedAt,
          confidence: 0.86,
        },
      ],
      synthesizedContext,
    };
  }

  const genericSummary =
    `Technical synthesis for "${normalizedTopic}": evaluate core domain invariants, interface boundaries, ` +
    'operational failure modes, latency/throughput trade-offs, and deterministic verification criteria before deployment.';

  return {
    query,
    normalizedTopic,
    mode: 'offline-fallback',
    latencyMs,
    sources: [
      {
        title: `${normalizedTopic} — Kavora Technical Reference Synthesis`,
        summary: genericSummary,
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(toWikipediaSlug(normalizedTopic))}`,
        provider: 'technical-synthesis-fallback',
        retrievedAt,
        confidence: 0.68,
      },
    ],
    synthesizedContext: genericSummary,
  };
}

/**
 * Resilient server-side live public intelligence fetcher.
 * Queries Wikipedia's keyless REST v1 Summary API with a strict 3000ms AbortSignal timeout
 * and falls back deterministically when offline, firewalled, or rate-limited.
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
  const cacheEnabled = options.useCache ?? (!options.offlineOnly && !options.fetchImpl && !isTestRuntimeEnv());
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

  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const combinedSignal = options.signal
    ? AbortSignal.any([options.signal, timeoutSignal])
    : timeoutSignal;

  const endpoint = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(slug)}`;

  try {
    const response = await fetcher(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'Api-User-Agent': 'KavoraServerEngine/1.0 (https://kavora.local)',
      },
      redirect: 'follow',
      cache: 'no-store',
      signal: combinedSignal,
    });

    if (!response || !response.ok) {
      return buildFallbackIntelligence(query, normalizedTopic, elapsedMs(), retrievedAt);
    }

    const payload: unknown = await response.json();
    if (!isRecord(payload)) {
      return buildFallbackIntelligence(query, normalizedTopic, elapsedMs(), retrievedAt);
    }

    const extract = typeof payload.extract === 'string' ? cleanInput(payload.extract) : '';
    if (!extract || payload.type === 'https://mediawiki.org/wiki/HyperSwitch/errors/not_found') {
      return buildFallbackIntelligence(query, normalizedTopic, elapsedMs(), retrievedAt);
    }

    const title =
      typeof payload.title === 'string' && payload.title.trim()
        ? cleanInput(payload.title)
        : normalizedTopic;
    const description =
      typeof payload.description === 'string' && payload.description.trim()
        ? cleanInput(payload.description)
        : undefined;

    let pageUrl = `https://en.wikipedia.org/wiki/${encodeURIComponent(slug)}`;
    if (isRecord(payload.content_urls) && isRecord(payload.content_urls.desktop)) {
      const candidateUrl = payload.content_urls.desktop.page;
      if (typeof candidateUrl === 'string' && /^https?:\/\//i.test(candidateUrl)) {
        pageUrl = candidateUrl;
      }
    }

    const summary = description ? `${title} (${description}): ${extract}` : extract;

    const result: LiveIntelligenceResult = {
      query,
      normalizedTopic: title,
      mode: 'live-public-api',
      latencyMs: elapsedMs(),
      sources: [
        {
          title,
          summary,
          url: pageUrl,
          provider: 'wikipedia-rest',
          retrievedAt,
          confidence: payload.type === 'disambiguation' ? 0.72 : 0.94,
        },
      ],
      synthesizedContext: summary,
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
  } catch {
    return buildFallbackIntelligence(query, normalizedTopic, elapsedMs(), retrievedAt);
  }
}
