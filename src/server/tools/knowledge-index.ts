import { isRecord, type ToolValidationIssue, type ToolValidationResult } from './tool-validation';

export interface QueryKnowledgeIndexInput {
  query: string;
  domain?: string;
  limit?: number;
}

export interface KnowledgeReferenceEntry {
  id: string;
  title: string;
  domain:
    | 'ai-systems'
    | 'distributed-systems'
    | 'databases'
    | 'security'
    | 'performance'
    | 'algorithms'
    | 'programming'
    | 'science'
    | 'history'
    | 'education'
    | 'everyday';
  tags: readonly string[];
  summary: string;
  keyPrinciples: readonly string[];
}

export interface ScoredKnowledgeEntry extends KnowledgeReferenceEntry {
  relevanceScore: number;
  matchedTerms: string[];
}

export interface QueryKnowledgeIndexOutput {
  query: string;
  totalIndexed: number;
  entries: ScoredKnowledgeEntry[];
  topMatchSummary: string;
}

export const KNOWLEDGE_REFERENCE_INDEX: readonly KnowledgeReferenceEntry[] = [
  {
    id: 'react-agent-architecture',
    title: 'ReAct Agent Loops & Deterministic Tool Grounding',
    domain: 'ai-systems',
    tags: ['react', 'agent', 'tool-calling', 'reasoning', 'schema', 'validation', 'orchestration'],
    summary:
      'ReAct architectures interleave explicit reasoning steps with validated server-side tool executions so numeric, structural, and factual claims are grounded in deterministic observations.',
    keyPrinciples: [
      'Validate every tool input against an explicit schema before execution.',
      'Bound tool-loop iterations and enforce strict per-tool AbortSignal timeouts.',
      'Feed structured tool observations back into synthesis without leaking secrets.',
    ],
  },
  {
    id: 'sse-streaming-backpressure',
    title: 'Server-Sent Events (SSE) & Incremental Token Streaming',
    domain: 'distributed-systems',
    tags: ['sse', 'streaming', 'event-stream', 'http', 'backpressure', 'abort', 'cancellation'],
    summary:
      'SSE delivers newline-delimited UTF-8 event frames over standard HTTP with low protocol overhead, ideal for streaming reasoning traces, token deltas, and telemetry metadata.',
    keyPrinciples: [
      'Set Content-Type: text/event-stream, Cache-Control: no-store, and X-Accel-Buffering: no.',
      'Propagate request.signal cancellation immediately to upstream streams and background tasks.',
      'Terminate streams with explicit usage metadata and completion sentinel frames.',
    ],
  },
  {
    id: 'rate-limiting-algorithms',
    title: 'Sliding-Window, Token-Bucket & Distributed Rate Limiting',
    domain: 'distributed-systems',
    tags: [
      'rate-limit',
      'sliding-window',
      'token-bucket',
      'leaky-bucket',
      'throttling',
      '429',
      'quota',
    ],
    summary:
      'Sliding-window and token-bucket rate limiters protect multi-tenant APIs from burst amplification while advertising deterministic Retry-After and X-RateLimit headers.',
    keyPrinciples: [
      'Sliding-window counters eliminate the 2x boundary-burst flaw of fixed-window counters.',
      'Token buckets accommodate short legitimate client bursts up to bucket capacity.',
      'Return HTTP 429 with X-RateLimit-Remaining and Retry-After so clients back off cleanly.',
    ],
  },
  {
    id: 'postgres-indexing-mvcc',
    title: 'PostgreSQL Indexing (B-Tree, GIN, HNSW) & MVCC Concurrency',
    domain: 'databases',
    tags: [
      'postgres',
      'postgresql',
      'sql',
      'index',
      'btree',
      'gin',
      'hnsw',
      'mvcc',
      'acid',
      'query',
    ],
    summary:
      'PostgreSQL combines MVCC snapshot isolation with specialized access methods: B-Tree for ordered range predicates, GIN for JSONB/full-text inverted lookups, and HNSW for approximate vector search.',
    keyPrinciples: [
      'Design composite B-Tree indexes with equality columns leading range predicates.',
      'Avoid SELECT * so index-only scans can satisfy queries from visibility-mapped pages.',
      'Parameterize every query ($1, $2) to eliminate SQL injection and leverage prepared plans.',
    ],
  },
  {
    id: 'distributed-consensus-idempotency',
    title: 'Raft Consensus, Quorum Replication & Idempotent Mutations',
    domain: 'distributed-systems',
    tags: ['raft', 'paxos', 'consensus', 'quorum', 'idempotency', 'outbox', 'distributed', 'cap'],
    summary:
      'Fault-tolerant distributed state machines combine quorum log replication (Raft/Paxos) for strongly consistent metadata with idempotency keys and transactional outboxes across service boundaries.',
    keyPrinciples: [
      'Require majority quorum (floor(N/2) + 1) acknowledgment before committing state transitions.',
      'Enforce client-supplied idempotency keys with atomic compare-and-set storage for retries.',
      'Pair retries with exponential backoff and full jitter to prevent retry storms.',
    ],
  },
  {
    id: 'caching-stampede-control',
    title: 'Multi-Tier Caching, TTL Jitter & Stampede Prevention',
    domain: 'performance',
    tags: ['cache', 'caching', 'redis', 'ttl', 'stampede', 'singleflight', 'cdn', 'invalidation'],
    summary:
      'High-throughput read paths combine cache-aside or stale-while-revalidate strategies with request coalescing (singleflight) and randomized TTL jitter to prevent hot-key cache stampedes.',
    keyPrinciples: [
      'Coalesce concurrent misses on the same key so only one worker recomputes upstream data.',
      'Apply +/-10-15% TTL jitter across bulk-loaded keys to avoid synchronized expiration cliffs.',
      'Measure cache hit ratio alongside tail latency (p95/p99) and stale-read bounds.',
    ],
  },
  {
    id: 'zero-trust-api-security',
    title: 'Zero-Trust API Security, OWASP Defenses & Secret Isolation',
    domain: 'security',
    tags: [
      'security',
      'owasp',
      'sql-injection',
      'xss',
      'ssrf',
      'byok',
      'auth',
      'jwt',
      'zero-trust',
    ],
    summary:
      'Defense-in-depth backend engineering treats all client payloads, headers, and retrieved text as untrusted, enforcing strict schema validation, parameterized queries, and credential redaction.',
    keyPrinciples: [
      'Never echo raw API keys, bearer tokens, or internal stack traces in responses or logs.',
      'Demote client-supplied system messages and validate every structural field at ingress.',
      'Enforce explicit host allowlists, redirect restrictions, and timeouts on outbound fetches.',
    ],
  },
  {
    id: 'llm-latency-token-economics',
    title: 'LLM Token Economics, KV-Cache & Tail-Latency Modeling',
    domain: 'ai-systems',
    tags: [
      'llm',
      'tokens',
      'cost',
      'latency',
      'ttft',
      'tpot',
      'kv-cache',
      'context-window',
      'budget',
    ],
    summary:
      'Inference cost and latency scale asymmetrically across prefill (prompt tokens, compute-bound, governs TTFT) and decode (completion tokens, memory-bandwidth-bound, governs TPOT).',
    keyPrinciples: [
      'Keep static instructions and reference schemas prefix-aligned to maximize KV-cache hits.',
      'Route latency-sensitive tasks to compact tiers and reserve deep reasoning budgets for complex synthesis.',
      'Track promptTokens, completionTokens, p95/p99 latency, and daily burn rate per workflow.',
    ],
  },
  {
    id: 'concurrency-littles-law',
    title: "Bounded Concurrency, Little's Law & Tail-Latency SLOs",
    domain: 'performance',
    tags: [
      'concurrency',
      'littles-law',
      'slo',
      'p95',
      'p99',
      'worker-pool',
      'throughput',
      'rps',
      'queue',
    ],
    summary:
      "Little's Law (L = lambda * W) links arrival rate (RPS), service latency, and in-flight concurrency; unbounded concurrency causes queueing delay spikes and memory exhaustion.",
    keyPrinciples: [
      'Size worker pools and connection pools explicitly against downstream saturation limits.',
      'Evaluate service health using p95/p99 tail latencies and error-budget burn rates rather than averages.',
      'Shed load early with bounded queues and explicit timeouts when upstream dependencies degrade.',
    ],
  },
  {
    id: 'syntax-error-debugging',
    title: 'Debugging Programming Syntax Errors',
    domain: 'programming',
    tags: [
      'programming',
      'typescript',
      'javascript',
      'python',
      'syntax',
      'syntax error',
      'compiler error',
      'parser error',
      'debugging',
    ],
    summary:
      'Programming syntax errors usually come from malformed tokens or structure, such as unmatched delimiters, missing separators, misspelled keywords, or invalid statement order. Compiler diagnostics identify where parsing first failed, which may be after the original mistake.',
    keyPrinciples: [
      'Start with the first compiler or parser diagnostic, inspect the reported line and the preceding line, and fix one error at a time.',
      'Check matching parentheses, brackets, and braces; quotes and template literals; commas, colons, semicolons, and language-specific statement rules.',
      'Use the smallest reproducing snippet and rerun the language parser or type checker after each fix; do not infer a specific correction without seeing the code.',
    ],
  },
  {
    id: 'binary-search-monotonic-invariants',
    title: 'Monotonic Binary Search & Boundary Invariant Verification',
    domain: 'algorithms',
    tags: [
      'binary-search',
      'algorithm',
      'complexity',
      'logarithmic',
      'sorted',
      'lower-bound',
      'upper-bound',
    ],
    summary:
      'Half-open interval binary search [lo, hi) maintains strict loop invariants to locate first or last matching boundaries in O(log n) comparisons and O(1) auxiliary space.',
    keyPrinciples: [
      'Compute mid = lo + Math.floor((hi - lo) / 2) to avoid integer overflow in fixed-width languages.',
      'Verify empty arrays, single-element arrays, duplicate runs, and off-range targets explicitly.',
      'Confirm monotonic ordering direction (ascending vs descending) matches the comparator.',
    ],
  },
  {
    id: 'cap-theorem-consistency-availability',
    title: 'CAP Theorem: Consistency, Availability, Partition Tolerance',
    domain: 'distributed-systems',
    tags: [
      'cap',
      'cap theorem',
      'consistency',
      'availability',
      'partition tolerance',
      'pacelc',
      'linearizability',
    ],
    summary:
      'The CAP theorem proves that a distributed data store handling a network partition must choose between linearizable consistency (C) and total availability (A) for every request, because partition tolerance (P) is mandatory in any real network.',
    keyPrinciples: [
      'During a partition, a system either rejects requests it cannot verify (CP) or serves possibly stale data (AP).',
      'PACELC adds the everyday trade-off: even without partitions, systems trade replication latency against consistency.',
      'Most production systems specify explicit per-workload guarantees instead of claiming to be simply CP or AP.',
    ],
  },
  {
    id: 'scientific-method-experimental-design',
    title: 'Scientific Method & Experimental Design',
    domain: 'science',
    tags: [
      'science',
      'scientific method',
      'hypothesis',
      'experiment',
      'control group',
      'peer review',
      'evidence',
      'reproducibility',
      'bias',
    ],
    summary:
      'The scientific method builds reliable knowledge by formulating falsifiable hypotheses, testing them with controlled experiments and statistical analysis, and subjecting results to peer review and independent replication.',
    keyPrinciples: [
      'A hypothesis must be falsifiable: state in advance what observation would refute it.',
      'Control groups and randomization isolate the variable under test from confounders.',
      'Correlation does not imply causation; prefer replicated, peer-reviewed evidence over single studies.',
    ],
  },
  {
    id: 'photosynthesis-cellular-energy',
    title: 'Photosynthesis & Cellular Energy',
    domain: 'science',
    tags: [
      'photosynthesis',
      'chlorophyll',
      'plants',
      'calvin cycle',
      'cellular respiration',
      'glucose',
      'oxygen',
      'mitochondria',
      'atp',
    ],
    summary:
      'Photosynthesis converts light energy into chemical energy in plants, algae, and some bacteria: light-dependent reactions split water and release oxygen while producing ATP and NADPH, and the Calvin cycle fixes carbon dioxide into sugars.',
    keyPrinciples: [
      'Overall equation in plain text: 6 CO2 + 6 H2O + light -> C6H12O6 + 6 O2.',
      'Cellular respiration runs the storage step in reverse: glucose + oxygen -> carbon dioxide + water + ATP, powering the cell.',
      'Chlorophyll absorbs mainly red and blue light and reflects green, which is why leaves look green.',
    ],
  },
  {
    id: 'plate-tectonics-earthquakes',
    title: 'Plate Tectonics, Earthquakes & Volcanoes',
    domain: 'science',
    tags: [
      'plate tectonics',
      'earthquake',
      'volcano',
      'continental drift',
      'seafloor spreading',
      'subduction',
      'ring of fire',
      'mantle',
    ],
    summary:
      "Plate tectonics describes Earth's rigid lithosphere as moving plates over the ductile mantle; interactions at divergent, convergent, and transform boundaries produce earthquakes, volcanoes, and mountain building.",
    keyPrinciples: [
      'Most earthquakes and volcanoes concentrate along plate boundaries, especially the Pacific Ring of Fire.',
      'Seafloor spreading at mid-ocean ridges creates new crust; subduction zones recycle old crust into the mantle.',
      'The moment magnitude scale is logarithmic in energy: each whole step up releases about 32 times more energy.',
    ],
  },
  {
    id: 'world-war-ii-overview',
    title: 'World War II (1939-1945)',
    domain: 'history',
    tags: [
      'world war ii',
      'ww2',
      'second world war',
      'allies',
      'axis powers',
      'holocaust',
      '1939',
      '1945',
      'united nations',
    ],
    summary:
      'World War II (1939-1945) was a global conflict between the Allied powers, including the United Kingdom, the Soviet Union, the United States, and China, and the Axis powers of Nazi Germany, Imperial Japan, and Fascist Italy, ending in Allied victory and the founding of the United Nations.',
    keyPrinciples: [
      "The European war began with the German invasion of Poland in September 1939 and ended with Germany's surrender in May 1945; the Pacific war ended in September 1945.",
      'The Holocaust systematically murdered six million Jews and millions of other victims.',
      'The Nuremberg Trials prosecuted leading Nazi officials for crimes against humanity and war crimes.',
    ],
  },
  {
    id: 'industrial-revolution',
    title: 'The Industrial Revolution',
    domain: 'history',
    tags: [
      'industrial revolution',
      'steam engine',
      'factory system',
      'textile',
      'steam power',
      'railway',
      'eighteenth century',
      'britain',
    ],
    summary:
      'The Industrial Revolution began in Britain in the late eighteenth century, mechanizing textile production, harnessing steam power, and shifting economies from agrarian workshops to factory-based industrial manufacturing.',
    keyPrinciples: [
      'Key drivers included cheap coal and iron, agricultural improvements that freed labor, and patent protection for inventions.',
      'Steam engines decoupled industry from water power and enabled railways and steamships.',
      'Industrialization raised long-run living standards but also produced harsh factory conditions and urban overcrowding that spurred labor reform.',
    ],
  },
  {
    id: 'learning-science-study-strategies',
    title: 'Learning Science & Effective Study Strategies',
    domain: 'education',
    tags: [
      'study',
      'learning',
      'spaced repetition',
      'active recall',
      'memory',
      'exam',
      'note-taking',
      'practice',
      'teaching',
    ],
    summary:
      'Research on learning shows that durable retention comes from effortful retrieval practice spaced over time, not from re-reading or highlighting; interleaving topics and self-testing build transferable understanding.',
    keyPrinciples: [
      'Active recall (self-testing) beats passive review; the effort of retrieval strengthens the memory trace.',
      'Spaced repetition across days and weeks outperforms massed cramming for long-term retention.',
      'Interleaving different problem types and explaining ideas in your own words improve transfer and expose gaps.',
    ],
  },
  {
    id: 'personal-finance-basics',
    title: 'Personal Finance Basics',
    domain: 'everyday',
    tags: [
      'budget',
      'savings',
      'compound interest',
      'debt',
      'emergency fund',
      'investing',
      'credit',
      'retirement',
    ],
    summary:
      'Personal finance basics: spend less than you earn, track where money goes, build an emergency fund, pay down high-interest debt first, and let long-term diversified investing benefit from compound interest.',
    keyPrinciples: [
      'Compound interest grows with time, so earlier consistent saving usually beats larger late saving.',
      'Keep a liquid emergency fund of several months of essential expenses before taking investment risk.',
      'High-interest debt such as credit cards compounds against you; repay it ahead of discretionary investing.',
    ],
  },
];

const QUERY_STOP_WORDS = new Set([
  'a',
  'an',
  'and',
  'are',
  'as',
  'at',
  'be',
  'by',
  'can',
  'do',
  'does',
  'explain',
  'for',
  'from',
  'how',
  'in',
  'into',
  'is',
  'it',
  'of',
  'on',
  'or',
  'please',
  'should',
  'tell',
  'that',
  'the',
  'their',
  'this',
  'to',
  'use',
  'what',
  'when',
  'where',
  'which',
  'why',
  'with',
  'about',
  'also',
  'could',
  'just',
  'would',
]);

function tokenizeSearchTerms(text: string): string[] {
  const rawTokens = text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
  const expanded: string[] = [];
  for (const token of rawTokens) {
    if (token.length >= 2 && !QUERY_STOP_WORDS.has(token)) {
      expanded.push(token);
    }
    if (token.includes('-')) {
      for (const part of token.split('-')) {
        if (part.length >= 2 && !QUERY_STOP_WORDS.has(part)) {
          expanded.push(part);
        }
      }
    }
  }
  return [...new Set(expanded)];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word containment so "raft" never matches inside "draft" or "craft". */
function containsWholeWord(haystackLower: string, term: string): boolean {
  return new RegExp(`\\b${escapeRegExp(term)}\\b`).test(haystackLower);
}

export function validateQueryKnowledgeInput(
  rawInput: unknown,
): ToolValidationResult<QueryKnowledgeIndexInput> {
  const errors: ToolValidationIssue[] = [];
  if (!isRecord(rawInput)) {
    return {
      success: false,
      errors: [{ path: 'input', code: 'invalid_type', message: 'Input must be a JSON object.' }],
    };
  }

  if (typeof rawInput.query !== 'string' || !rawInput.query.trim()) {
    errors.push({
      path: 'query',
      code: 'invalid_query',
      message: 'query must be a non-empty string.',
    });
  } else if (rawInput.query.length > 2000) {
    errors.push({
      path: 'query',
      code: 'query_too_long',
      message: 'query must not exceed 2,000 characters.',
    });
  }

  let limit: number | undefined;
  if (rawInput.limit !== undefined) {
    if (
      typeof rawInput.limit !== 'number' ||
      !Number.isInteger(rawInput.limit) ||
      rawInput.limit < 1 ||
      rawInput.limit > 10
    ) {
      errors.push({
        path: 'limit',
        code: 'invalid_limit',
        message: 'limit must be an integer between 1 and 10.',
      });
    } else {
      limit = rawInput.limit;
    }
  }

  let domain: string | undefined;
  if (rawInput.domain !== undefined) {
    if (typeof rawInput.domain !== 'string' || rawInput.domain.length > 80) {
      errors.push({
        path: 'domain',
        code: 'invalid_domain',
        message: 'domain must be a string of at most 80 characters.',
      });
    } else if (rawInput.domain.trim()) {
      domain = rawInput.domain.trim().toLowerCase();
    }
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      query: (rawInput.query as string).trim(),
      ...(domain ? { domain } : {}),
      ...(limit !== undefined ? { limit } : {}),
    },
  };
}

/** Query curated server-side technical reference entries with deterministic relevance scoring. */
export function queryKnowledgeIndex(input: QueryKnowledgeIndexInput): QueryKnowledgeIndexOutput {
  const limit = input.limit ?? 3;
  const queryTerms = tokenizeSearchTerms(input.query);
  const lowerQuery = input.query.toLowerCase();

  const candidates = input.domain
    ? KNOWLEDGE_REFERENCE_INDEX.filter((entry) => entry.domain.includes(input.domain!))
    : KNOWLEDGE_REFERENCE_INDEX;

  const scored: ScoredKnowledgeEntry[] = [];

  for (const entry of candidates) {
    const titleLower = entry.title.toLowerCase();
    const summaryLower = entry.summary.toLowerCase();
    const principlesLower = entry.keyPrinciples.join(' ').toLowerCase();
    const tagSet = new Set(entry.tags.map((t) => t.toLowerCase()));
    const corpusTerms = tokenizeSearchTerms(
      `${entry.title} ${entry.tags.join(' ')} ${entry.summary} ${principlesLower}`,
    );

    const matchedTerms: string[] = [];
    let rawPoints = 0;

    for (const term of queryTerms) {
      let matched = false;
      if (tagSet.has(term)) {
        rawPoints += 26;
        matched = true;
      }
      if (containsWholeWord(titleLower, term)) {
        rawPoints += 22;
        matched = true;
      }
      if (containsWholeWord(summaryLower, term) || containsWholeWord(principlesLower, term)) {
        rawPoints += 12;
        matched = true;
      }
      if (
        !matched &&
        term.length >= 5 &&
        corpusTerms.some(
          (corpusTerm) =>
            corpusTerm.startsWith(term.slice(0, 4)) || term.startsWith(corpusTerm.slice(0, 4)),
        )
      ) {
        rawPoints += 8;
        matched = true;
      }
      if (matched) matchedTerms.push(term);
    }

    if (lowerQuery.length >= 4 && titleLower.includes(lowerQuery)) {
      rawPoints += 30;
    }

    if (rawPoints > 0) {
      // Scale the coverage bonus by match strength so one weak fuzzy hit alone
      // cannot reach the high-confidence hit band (>= 24) used by planners.
      const coverageBoost =
        queryTerms.length > 0
          ? Math.round((matchedTerms.length / queryTerms.length) * Math.min(20, rawPoints * 0.5))
          : 0;
      const relevanceScore = Math.min(100, Math.max(10, rawPoints + coverageBoost));
      scored.push({
        ...entry,
        relevanceScore,
        matchedTerms,
      });
    }
  }

  scored.sort(
    (left, right) => right.relevanceScore - left.relevanceScore || left.id.localeCompare(right.id),
  );

  const entries = scored.slice(0, limit);
  const topMatchSummary =
    entries.length > 0
      ? `${entries[0]!.title} (relevance ${entries[0]!.relevanceScore}/100): ${entries[0]!.summary}`
      : 'No exact technical reference entry matched the query terms.';

  return {
    query: input.query,
    totalIndexed: KNOWLEDGE_REFERENCE_INDEX.length,
    entries,
    topMatchSummary,
  };
}

// ============================================================================
// 4. fetch_live_intelligence — Registered Server Tool Adapter
// ============================================================================

