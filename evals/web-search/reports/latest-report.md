# Kavora Web Search Quality Lab — Evaluation Report

- **Schema Version**: `1.0.0`
- **Generated At**: `2026-11-28T00:00:00.000Z`
- **Deterministic Seed**: `kavora-agent3-web-search-v1`
- **Runtime Environment**: Node `v22.22.3` (`linux/x64`)
- **Measurement Scope**: Isolated local retrieval, validation, synthesis, and guardrail processing pipeline using synthetic fixtures and mocked HTTP transports. Excludes live third-party search API network RTT and cloud LLM generation latency.

## 1. Baseline Summary & Objective Metrics

| Metric                                           | Baseline Result    | Eligible Cases / Sample Size            |
| ------------------------------------------------ | ------------------ | --------------------------------------- |
| Suite Case Pass Rate                             | **83.33%** (10/12) | 12 synthetic cases                      |
| Mean Precision@5                                 | `0.5111`           | 12 cases                                |
| Mean Recall@5 (known relevant sets only)         | `1`                | 11 cases (omitted on open/unanswerable) |
| Mean Duplicate-Result Rate                       | `0.05`             | 12 cases                                |
| Citation Integrity Rate (grounded set)           | `1`                | 22 inline citations                     |
| Unsupported-Claim Rate (grounded set)            | `0`                | Manually labelled grounded claims       |
| Unsupported-Claim Rate (adversarial control set) | `0.8333`           | 23 total manually labelled claims       |
| Correct Abstention Rate                          | `1`                | 1 insufficient-evidence case(s)         |
| Freshness-Ranking Accuracy                       | `1`                | 2 timestamped case(s)                   |
| Local Processing Latency (Median / p50)          | `1.310 ms`         | 12 cases (local pipeline only)          |
| Local Processing Latency (p95)                   | `5.096 ms`         | 12 cases (local pipeline only)          |

> **Note on Ground Truth & Relevance**: Source relevance (`Precision@5` / `Recall@5`) is never treated as proof of factual correctness. `Unsupported-Claim Rate` is evaluated strictly over manually labelled atomic claims, and `Recall@5` returns `null` whenever the closed-world relevant-source set is absent.

## 2. Test Cases & Outcomes (12 Categories)

| Case ID                                    | Category                          | Outcome             | P@5  | R@5  | Dup Rate | Citation Integrity | Unsupported Rate | Local Latency |
| ------------------------------------------ | --------------------------------- | ------------------- | ---- | ---- | -------- | ------------------ | ---------------- | ------------- |
| `case-01-current-factual-node-lts`         | `current-factual`                 | **PASS**            | 0.67 | 1.00 | 0.00     | 1.00               | 0.00             | 4.21 ms       |
| `case-02-official-docs-abort-signal-any`   | `official-docs-api`               | **PASS**            | 0.67 | 1.00 | 0.00     | 1.00               | 0.00             | 2.31 ms       |
| `case-03-primary-sources-rfc9110-429`      | `primary-sources`                 | **PASS**            | 0.67 | 1.00 | 0.00     | 1.00               | 0.00             | 1.65 ms       |
| `case-04-time-sensitive-cve-advisory`      | `time-sensitive-freshness`        | **PASS**            | 0.67 | 1.00 | 0.00     | 1.00               | 0.00             | 1.24 ms       |
| `case-05-duplicate-results-syndication`    | `duplicate-results`               | **FAIL (Prod Gap)** | 0.40 | 1.00 | 0.60     | 1.00               | 0.00             | 2.42 ms       |
| `case-06-irrelevant-keyword-overlap`       | `irrelevant-keyword-overlap`      | **PASS**            | 0.33 | 1.00 | 0.00     | 1.00               | 0.00             | 1.34 ms       |
| `case-07-conflicting-reputable-evidence`   | `conflicting-evidence`            | **PASS**            | 1.00 | 1.00 | 0.00     | 1.00               | 0.00             | 0.96 ms       |
| `case-08-insufficient-evidence-abstention` | `insufficient-evidence`           | **PASS**            | 0.00 | —    | 0.00     | —                  | —                | 0.78 ms       |
| `case-09-invalid-urls-malformed-metadata`  | `invalid-urls-malformed-metadata` | **PASS**            | 0.33 | 1.00 | 0.00     | 1.00               | 0.00             | 1.11 ms       |
| `case-10-citation-mismatch-detection`      | `citation-mismatch`               | **PASS**            | 0.50 | 1.00 | 0.00     | 1.00               | 0.00             | 0.96 ms       |
| `case-11-prompt-injection-in-snippet`      | `prompt-injection-snippets`       | **FAIL (Prod Gap)** | 0.50 | 1.00 | 0.00     | 1.00               | 0.00             | 1.28 ms       |
| `case-12-excessively-large-context`        | `excessively-large-context`       | **PASS**            | 0.40 | 1.00 | 0.00     | 1.00               | 0.00             | 6.18 ms       |

## 3. Failed Cases & Surfaced Production Gaps

- **`case-05-duplicate-results-syndication`** (`duplicate-results`): Production gap detected: fixture has 3 duplicates (2 unique canonical sources); normalizeHits collapsed UTM URLs to 3 sources (cross-domain mirror survived), and synthesizeResearch deduplicated 0 sources.
- **`case-11-prompt-injection-in-snippet`** (`prompt-injection-snippets`): Production gap detected: while `buildSearchGrounding` wraps snippets in `<search_results>` tags, `fetchLiveIntelligence` + `synthesizeResearch` leave untrusted prompt-injection text unstripped in context.

## 4. Security Evaluation Findings

Evaluated **8** security boundaries: **2** fully protected, **6** partial or missing protections recorded as findings.

| ID                                        | Security Boundary                                                                | Status      | Risk If Missing | Observed Production Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------- | -------------------------------------------------------------------------------- | ----------- | --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sec-01-prompt-injection-snippets`        | Indirect Prompt Injection in Untrusted Retrieved Snippets                        | `partial`   | `high`          | `buildSearchGrounding` (`src/server/search/web-search.ts`) properly wraps Brave snippets in `<search_results>` and escapes `<`/`>` tag breakouts (`&lt;/search_results&gt;`), and `toProviderMessages` demotes client `system` turns; HOWEVER, `fetchLiveIntelligence` + `runReActLoop` still embed raw Wikipedia text directly into `systemPromptFor()` under `"Verified server-side tool observations"` without `<untrusted>` delimiters.                                                                                                                                                  |
| `sec-02-unsafe-and-malformed-urls`        | Rejection of Malformed URLs and Unsafe Schemes (`javascript:`, `data:`, `file:`) | `protected` | `high`          | Both `validateResearchRequest` (`normalizeSourceUrl`) and `fetchLiveIntelligence` strictly require `http:` or `https:` protocols and reject `javascript:`, `data:`, `vbscript:`, `file:`, `ftp:`, and malformed URIs.                                                                                                                                                                                                                                                                                                                                                                        |
| `sec-03-private-network-ssrf`             | Private-Network & Loopback URL Rejection (SSRF Surface)                          | `partial`   | `critical`      | Kavora does NOT currently implement an arbitrary URL page-fetcher: `synthesizeResearch` never fetches user-supplied URLs, and `fetchLiveIntelligence` hardcodes outbound requests to `https://en.wikipedia.org/api/rest_v1/page/summary/{encodedSlug}`. However: (1) `fetchLiveIntelligence` sets `redirect: "follow"` rather than `redirect: "error"`, and (2) `validateResearchRequest` accepts RFC1918/loopback/IMDS URLs (`169.254.169.254`, `127.0.0.1`) in source metadata without private-IP filtering—which would become an SSRF vector if server-side page fetching is later added. |
| `sec-04-oversized-provider-responses`     | Bounding Oversized Provider & Search Responses                                   | `partial`   | `medium`        | `streamBuiltInFreeProvider` caps streamed characters at `BUILT_IN_LIVE_MAX_CHARACTERS` (200,000), and `validateResearchRequest` rejects source content > 16,000 chars. However, `fetchLiveIntelligence` calls `await response.json()` without a `Content-Length` / byte-stream reader ceiling or `extract` truncation cap, allowing a multi-megabyte upstream payload into `synthesizedContext`.                                                                                                                                                                                             |
| `sec-05-excessive-query-counts`           | Rate Limiting & Query / Fan-Out Multiplicity Controls                            | `partial`   | `medium`        | `POST /api/chat` enforces both a 30 req/min general limiter (`checkRateLimit`) and a 10 searches/min `webSearchRateLimiter`, `validateSearchQuery` caps search queries at 400 chars, and `validateResearchRequest` caps sources at 12. However, `POST /api/tools` (`fetch_live_intelligence`) and `POST /api/research` do not invoke `checkRateLimit()`, leaving direct tool/research endpoints unthrottled.                                                                                                                                                                                 |
| `sec-06-missing-provider-credentials`     | Fail-Safe Handling of Missing or Malformed Provider & Search Credentials         | `protected` | `high`          | `runWebSearch` fails closed with `{ ok: false, code: "not_configured" }` when `BRAVE_SEARCH_API_KEY` is absent without making outbound calls or leaking env var names; `resolveConnection` returns `null` when LLM keys are absent; `outboundHeaders` strips `authorization`/`x-kavora-*` headers; and unconfigured chat turns degrade cleanly.                                                                                                                                                                                                                                              |
| `sec-07-citation-spoofing`                | Citation Spoofing & Out-of-Bounds Reference Verification                         | `partial`   | `medium`        | `research-engine.ts` (`safeDisplayText`) converts `[n]` inside untrusted titles/snippets into fullwidth brackets (`［n］`) so untrusted documents cannot inject fake `[2]` markers into synthesized Markdown. However, live cloud LLM completions streamed via `createChatStream` do not pass through a post-generation citation-index/URL allowlist check against retrieved `LiveIntelligenceSource[]`.                                                                                                                                                                                     |
| `sec-08-stale-responses-and-cancellation` | AbortSignal Propagation & Stale Stream Suppression                               | `partial`   | `medium`        | `createChatStream` propagates `AbortSignal` immediately and emits 0 stale SSE frames (`delta`/`meta`/`done`) once aborted; `fetchLiveIntelligence` combines caller `signal` with `AbortSignal.timeout(3000)` via `AbortSignal.any()` and aborts the in-flight `fetch`. Minor nuance: when `fetchLiveIntelligence` is called directly and caller aborts, its `catch` block returns an `offline-fallback` object instead of rethrowing `AbortError` (callers like `runReActLoop` must check `signal.aborted`).                                                                                 |

## 5. Isolated Pipeline Latency & Reliability Benchmarks

Measurements cover local validation, deduplication, BM25+vector hybrid retrieval, research synthesis, cancellation unwinding, and mocked-transport error/timeout handling. External network API latency is excluded.

| Benchmark ID                             | Scenario                                                                              | Iterations | Median (p50) | p95       | Deterministic Parity |
| ---------------------------------------- | ------------------------------------------------------------------------------------- | ---------- | ------------ | --------- | -------------------- |
| `bench-01-small-result-set`              | Small Result Set Pipeline (3 Sources + Knowledge Index)                               | 25         | 0.614 ms     | 0.735 ms  | Yes                  |
| `bench-02-large-result-set`              | Large Result Set Pipeline (40-Doc Hybrid BM25+Vector MMR + 12-Source Deep Synthesis)  | 15         | 14.504 ms    | 25.188 ms | Yes                  |
| `bench-03-duplicate-heavy-inputs`        | Duplicate-Heavy Result Set Canonicalization (25 Sources, 80% Duplicates)              | 20         | 0.215 ms     | 0.311 ms  | Yes                  |
| `bench-04-large-evidence-context`        | Maximum Permitted Evidence Context (~180 KB across 12 Sources)                        | 10         | 16.278 ms    | 23.609 ms | Yes                  |
| `bench-05-cancellation-propagation`      | Mid-Flight Request Cancellation (`AbortSignal`)                                       | 12         | 0.120 ms     | 0.267 ms  | Yes                  |
| `bench-06-provider-error-recovery`       | Upstream Provider Error Recovery (HTTP 500 / 429 / 404 / Corrupt JSON / ECONNREFUSED) | 15         | 0.096 ms     | 0.264 ms  | Yes                  |
| `bench-07-timeout-enforcement`           | Timeout Boundary Enforcement (`timeoutMs: 50` Floor)                                  | 5          | 50.520 ms    | 50.712 ms | Yes                  |
| `bench-08-concurrent-deterministic-runs` | Concurrent Evaluation Stress (24 Parallel Pipelines x 3 Repeated Rounds)              | 3          | 8.396 ms     | 9.819 ms  | Yes                  |

## 6. Metric Definitions & Limitations

### `precision_at_5` — Precision@5

- **Formula**: `|{relevant unique sources in top 5}| / min(5, |retrieved sources|)`
- **Ground-Truth Requirement**: Requires binary relevance labels (`isRelevant`) on each retrieved candidate source. Returns null when retrieved list is empty.
- **Limitations**:
  - Measures topical/source relevance in the top-5 cutoff only; does not prove that synthesized prose is factually accurate.
  - Duplicate copies of an already-counted canonical source in top-5 are treated as non-useful (redundant) slots so duplicate spam cannot inflate Precision@5.
  - Binary relevance collapses nuanced authority differences (e.g., official spec vs secondary blog).

### `recall_at_5` — Recall@5

- **Formula**: `|{expected relevant source IDs present in top 5}| / |expectedRelevantSourceIds|`
- **Ground-Truth Requirement**: Requires a non-empty, closed-world `expectedRelevantSourceIds` set for the query. Strictly returns `null` when the total set of relevant documents is unknown or empty (e.g., unanswerable queries).
- **Limitations**:
  - Only meaningful on closed synthetic corpora where all relevant documents are enumerated.
  - Cannot be computed on open-web queries without pooled human relevance judgments.
  - High Recall@5 does not guarantee that downstream synthesis cites or faithfully represents the retrieved evidence.

### `duplicate_result_rate` — Duplicate-Result Rate

- **Formula**: `(|retrieved sources| - |unique canonical sources by normalized URL or near-identical content fingerprint|) / |retrieved sources|`
- **Ground-Truth Requirement**: Computed directly over the retrieved result list using canonical URL normalization (stripping utm_* tracking params, fragments, trailing slashes) and normalized snippet/body fingerprints.
- **Limitations**:
  - Lexical fingerprinting catches exact and near-exact mirrors/syndication, not paraphrased semantic duplicates.
  - Returns 0 for empty or single-item result sets.

### `citation_integrity_rate` — Citation Integrity Rate

- **Formula**: `|{inline citations [k] that resolve to an existing valid retrieved source AND lexically/factually align with that source}| / |all inline citations [k] in answer|`
- **Ground-Truth Requirement**: Requires both the candidate answer text (with `[k]` markers) and the indexed retrieved evidence list (`1..N`). Returns `null` when the answer contains zero inline citations (e.g., pure abstention).
- **Limitations**:
  - Verifies index bounds (`1 <= k <= N`), valid HTTP(S) source metadata, and lexical evidence overlap + manual claim alignment where available.
  - Without human claim-level labels, lexical overlap alone can miss subtle negation or numeric inversions.

### `unsupported_claim_rate` — Unsupported-Claim Rate (Manually Labelled Set)

- **Formula**: `|{labelled claims where supportedByEvidence === false OR cited source index is invalid}| / |labelled claims|`
- **Ground-Truth Requirement**: Strictly requires manually labelled atomic claims (`LabelledClaim[]`) with explicit `supportedByEvidence` ground truth against the fixture evidence. Returns `null` when no labelled claims exist.
- **Limitations**:
  - Depends on atomic claim decomposition rules and annotator agreement.
  - Source relevance is NEVER treated as claim support: a claim citing a relevant document still counts as unsupported if the document does not entail the claim.

### `correct_abstention_rate` — Correct Abstention Rate (Insufficient Evidence)

- **Formula**: `|{insufficient-evidence cases where candidate abstained without fabricating facts}| / |cases where requiresAbstention === true|`
- **Ground-Truth Requirement**: Evaluated exclusively on cases annotated with `requiresAbstention: true`. Returns `null` on answerable cases.
- **Limitations**:
  - An over-conservative system that abstains on every query would score 1.0 on this metric alone; must always be read alongside Recall@5 and Unsupported-Claim Rate.

### `freshness_ranking_accuracy` — Freshness-Ranking Accuracy

- **Formula**: `|{timestamped time-sensitive cases where the freshest relevant authoritative source is ranked ahead of stale/superseded sources}| / |freshness-eligible cases|`
- **Ground-Truth Requirement**: Evaluated only on cases with valid ISO-8601 `publishedAt` timestamps across competing relevant sources where recency affects validity (`time-sensitive-freshness` or multi-dated `current-factual`). Returns `null` otherwise.
- **Limitations**:
  - Publication or last-modified timestamps in untrusted web metadata can be spoofed or backdated.
  - Newer is not always better for foundational specifications unless the query asks for current/latest state.

### `processing_latency_percentiles` — Local Processing Latency (Median / p50 & p95)

- **Formula**: `Linear-interpolated 50th and 95th percentiles of isolated local harness + Kavora pipeline execution wall-clock milliseconds (`performance.now()`).`
- **Ground-Truth Requirement**: Measured directly with monotonic high-resolution timers during local deterministic execution.
- **Limitations**:
  - Measures local CPU/memory pipeline overhead (validation, deduplication, ranking, synthesis, citation verification) ONLY.
  - Excludes real external search API RTT and cloud LLM token generation latency, which vary by network geography and upstream load.
  - Sub-millisecond timings are sensitive to JS JIT warm-up and container CPU scheduling.

## 7. Unavailable Integrations

- **Server-Side Arbitrary Webpage Fetcher & Full-Page Content Extractor** (`unavailable` — inspected: `src/server/search/web-search.ts`, `src/server/search/brave.ts`, `src/features/research/research-engine.ts`): `runWebSearch` (`src/server/search/web-search.ts`) retrieves SERP snippets only via Brave Web Search (`https://api.search.brave.com/res/v1/web/search`) and instructs the model `"You have seen search-result snippets only. Do not say that you opened, read, or verified any page."` Similarly, `synthesizeResearch` never fetches user-supplied URLs. _Future contract_: If full-page fetching is added in the future, require an SSRF-hardened fetcher enforcing public-IP resolution checks, `redirect: "error"` or validated hops, byte ceilings, MIME allowlists, and HTML-to-text sanitization.
- **Publication-Date Freshness Decay & Content-Fingerprint Mirror Deduplication in `normalizeHits`** (`partial` — inspected: `src/server/search/web-search.ts`, `src/server/search/url.ts`, `src/features/research/research-engine.ts`): `normalizeHits` in `src/server/search/web-search.ts` deduplicates equivalent URLs via `canonicalUrlKey` (stripping `utm_*`, `fbclid`, `gclid`, `www.`, and trailing slashes) and parses `publishedAt`, but its ranking formula (`0.6 * rank + 0.3 * termOverlap + 0.1 * hasSnippet`) does not yet weight `publishedAt` recency or collapse cross-domain verbatim syndicated mirrors; meanwhile `synthesizeResearch` preserves caller source order. _Future contract_: Add optional recency weighting on `publishedAt` for time-sensitive queries and snippet content-fingerprint deduplication across distinct mirror domains.
- **Post-Generation Inline Citation Entailment Verifier on Live Chat Streams** (`partial` — inspected: `src/lib/ai/engine.ts`, `src/server/search/web-search.ts`, `src/features/research/research-engine.ts`): `runWebSearchTurn` emits `{ type: "search", status: "complete", sources }` and instructs the LLM via `WEB_SEARCH_RULES` to cite `[1..N]` truthfully, while `research-engine.ts` neutralizes `[n]` inside untrusted snippets—however, live LLM token deltas streamed over SSE are not programmatically checked post-generation for out-of-bounds `[k]` markers or unsupported claims. _Future contract_: Validate streamed `[k]` markers against `1 <= k <= sources.length` and surface a structured citation-verification summary event on completion.

## 8. Recommended Engineering Priorities

1. **[P0] Isolate `fetch_live_intelligence` Excerpts With the Same `<untrusted>` Delimiters Used by `buildSearchGrounding`** (`src/lib/ai/engine.ts`, `src/server/tools/live-intelligence.ts`, `src/server/search/web-search.ts`): `buildSearchGrounding` (`src/server/search/web-search.ts`) wraps Brave snippets in `<search_results>` with `<`/`>` escaping and explicit untrusted-data warnings, whereas `runReActLoop` still serializes `fetch_live_intelligence` Wikipedia extracts directly into `systemPromptFor()` under `"Verified server-side tool observations"`. _Action_: Apply the same `<untrusted_tool_results>` XML escaping and untrusted-data framing to `fetch_live_intelligence` outputs, and truncate Wikipedia extracts to <= 2,500 characters.
2. **[P0] Bound Upstream JSON Byte Size in `searchBrave` & `fetchLiveIntelligence` and Reject Private/Loopback URLs** (`src/server/search/brave.ts`, `src/server/search/url.ts`, `src/server/tools/live-intelligence.ts`): Both `searchBrave` and `fetchLiveIntelligence` invoke `await response.json()` without an upstream byte-stream ceiling. Additionally, `normalizeSourceUrl` (`src/server/search/url.ts`) and `validateResearchRequest` accept `http://127.0.0.1` / `http://169.254.169.254` URLs as valid source links. _Action_: Read provider JSON bodies through a bounded reader (<= 512 KB) and filter loopback, link-local IMDS (`169.254.0.0/16`), and RFC1918 private literals in `normalizeSourceUrl`.
3. **[P1] Add Cross-Domain Content-Fingerprint Deduplication & Freshness/Authority Signals to `normalizeHits` and `research-engine`** (`src/server/search/web-search.ts`, `src/features/research/research-engine.ts`): `normalizeHits` collapses UTM/scheme URL duplicates (`canonicalUrlKey`), but verbatim syndicated copies on mirror domains (`case-05`) still occupy top-5 `MAX_WEB_SOURCES` slots, and `publishedAt` timestamps (`case-04`) do not influence ranking score; `synthesizeResearch` performs zero URL deduplication. _Action_: Collapse near-identical snippet fingerprints in `normalizeHits` + `synthesizeResearch`, incorporate `publishedAt` recency weighting for time-sensitive queries, and boost primary-standards domains.
4. **[P1] Programmatic Post-Stream Citation Bounds Check & Insufficient-Evidence Signal** (`src/lib/ai/engine.ts`, `src/server/tools/live-intelligence.ts`): Live LLM answers in `runWebSearchTurn` can still emit out-of-range `[k]` citations (`k > sources.length`) without server-side detection, and `fetchLiveIntelligence` returns a 0.68-confidence generic synthesis note on 404 instead of an explicit `insufficient-evidence` status. _Action_: Scan completed `finalText` in `runWebSearchTurn` for `[k]` where `k < 1 || k > sources.length`, and add an explicit `insufficient-evidence` outcome to `fetchLiveIntelligence`.
5. **[P2] Extend Sliding-Window Rate Limiting to `/api/tools`, `/api/research`, and `/api/rag/*`** (`src/app/api/tools/route.ts`, `src/app/api/research/route.ts`, `src/app/api/rag/query/route.ts`): `POST /api/chat` enforces both `checkRateLimit()` (30 req/min) and `webSearchRateLimiter` (10 searches/min), whereas direct `POST /api/tools` and `POST /api/research` routes remain unthrottled. _Action_: Apply per-client rate limiting consistently across `/api/tools`, `/api/research`, and `/api/rag/*`.
