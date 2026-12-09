# Live user-facing summary streaming

- Request only a brief user-facing approach summary in legacy `<thought>` tags, never private internal reasoning. `thought_delta` remains a compatibility event name, not a claim to expose internal deliberation.
- Preserve the existing route's auth, rate limits, failure handling, and no-tag `delta` contract. Tagged summaries use `thought_delta`, `thought_end`, then `text_delta`; split tags and UTF-8 must remain safe.
- Render received summary text immediately, with no animation, timer, or invented content. Start expanded while active; collapse on completion, retaining a manual toggle.
- Scroll to the latest text on every text-state change using an instant scrollTop assignment.
- Regression coverage: immediate burst rendering, instant scroll on updates, completion/manual toggle, safe prompt contract, and existing parser/route normal, malformed, auth, rate-limit, and provider-error suites.
