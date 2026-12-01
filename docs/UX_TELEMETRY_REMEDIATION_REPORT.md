# Secret 2 remediation report

## Findings and evidence

- PR #112 CI runs 46366301034 and 46366300916 failed during the full Vitest suite; build was skipped. GitHub annotations include chat stream ordering assertions, timeouts and missing workspace controls. Full run log download was blocked by the sandbox network allowlist, so precise root causes remain unconfirmed.
- The local latest-main baseline failed 22 tests in 13 files before these changes. After changes it again failed 22 in 13 files. These failures require separate investigation; identical counts do not prove identical causes.
- Global mutation and network counters suppressed dead clicks due to unrelated activity. They have been replaced with bounded per-control observation. Risk: medium; inference remains imperfect. Focused tests cover unrelated DOM and fetch activity.
- Hotspots previously did not affect the audit output. The report now validates and sorts hotspot evidence and presents route-based candidate sources, not asserted component attribution. Risk: low, reporting only. No production report was available for verification.
- Automatic workflow merging has been removed. Generic attribution is insufficient for automatic source edits, so the runner produces no automatic fixes until stronger evidence is available.

## Verification

On this checkout: typecheck exit 0, lint exit 0 (seven pre-existing warnings), focused UX tests exit 0 (nine tests), full suite exit 1 (22 failures; 667 passed), build exit 0. Build logs an existing RAG persistence diagnostic without production configuration. Local Node is 22; repository specifies 24.

Static audit ran without a telemetry report: 47 heuristic warnings, 0 observed candidates and 0 fixes. No real browser audit was run; no browser test infrastructure or browser is installed. The static warnings are not evidence of measured layout defects. No production migration or configuration was changed.

Remaining work: real-browser mobile/desktop measurements and accessibility checks; complete CI log/root-cause investigation; tests for all requested edge cases and improver safety; exact allowlisted component attribution and verified patch generation; SQL counter saturation and production database verification. This is a partial hardening PR, not production verification.
