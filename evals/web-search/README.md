# Kavora Web Search Quality Lab (Agent 3)

Independent, deterministic evaluation harness measuring whether Kavora's search, retrieval, and research-synthesis modules produce accurate, relevant, fresh, safe, and well-cited answers.

## Ownership & File Safety Boundary

This directory (`evals/web-search/`) and its standalone test suite (`tests/web-search-eval/`) are owned exclusively by **Agent 3**:

- Zero edits to `package.json`, `package-lock.json`, `src/styles/tokens.css`, `src/styles/workspace.css`, or any `src/components/**` / `src/features/**` / `src/server/**` files owned by Agents 1 and 2.
- Exercises existing Kavora production interfaces (`runWebSearch`, `normalizeHits`, `buildSearchGrounding`, `normalizeSourceUrl`, `fetchLiveIntelligence`, `validateResearchRequest`, `synthesizeResearch`, `queryKnowledgeIndex`, `HybridRetriever`, `runReActLoop`, `createChatStream`, `checkRateLimit`) via read-only TypeScript imports and mocked `fetch` transports.

## Structure

- `types.ts` — Schema contracts (`1.0.0`) for synthetic cases, labelled claims, objective metrics, security findings, benchmarks, and unavailable integrations.
- `fixtures.ts` — 12 deterministic synthetic evaluation cases (covering all 12 required Phase 2 categories) plus 5 adversarial control samples verifying hallucination, citation-spoofing, and prompt-injection detection.
- `metrics.ts` — Phase 3 objective calculators (`Precision@5`, `Recall@5`, `Duplicate-Result Rate`, `Citation Integrity Rate`, `Unsupported-Claim Rate`, `Correct Abstention Rate`, `Freshness-Ranking Accuracy`, and `p50`/`p95` local latency) with documented ground-truth preconditions and limitations.
- `benchmarks.ts` — Phase 4 isolated pipeline latency & reliability benchmarks (small/large result sets, 80% duplicate bursts, ~180 KB evidence contexts, `AbortSignal` cancellation, HTTP/JSON/network provider errors, 50 ms timeout enforcement, and 24-worker concurrent deterministic runs).
- `security-eval.ts` — Phase 5 security boundary checks (prompt injection in snippets, unsafe URL schemes, private-network SSRF surface, oversized responses, rate limiting, missing credentials, citation spoofing, and stale stream suppression).
- `runner.ts` — Orchestrates all evaluations and records unavailable integrations + prioritized engineering recommendations.
- `report-generator.ts` — Renders `reports/latest-report.json` and `reports/latest-report.md`.

## Running the Harness

Run only the narrow Web Search Quality Lab suite:

```bash
npx vitest run tests/web-search-eval/web-search-quality-lab.test.ts
```

Regenerate `evals/web-search/reports/latest-report.{json,md}`:

```bash
WRITE_WEB_SEARCH_EVAL_REPORTS=1 npx vitest run tests/web-search-eval/web-search-quality-lab.test.ts
```
