# Architecture

Kavora is a Next.js App Router project with TypeScript (strict) and Tailwind CSS. Source code lives in `src/` with the `@/*` import alias pointing to `src/*`.

## Design tokens and components

- `src/styles/tokens.css` is the single source for light/dark colors, typography, spacing, radii, motion, focus, shadow, and z-index values. Dark is the default; `.light` provides the light palette.
- `src/app/globals.css` imports the token file and exposes semantic Tailwind utilities through `@theme inline`. Component styling must use these utilities or reference a token with `var(--token-name)`; do not introduce raw color or pixel values in `src/components`.
- `src/components/ui` contains the shared token-backed shadcn primitives. `src/components/layout/theme-provider.tsx` configures persistent light, dark, and system themes; `ThemeToggle` is reusable but is not placed on product screens.
- `/design` is a noindex reference page for the palette, type and spacing scales, component states, and interaction tokens. The home route is the conversation workspace.
- Token constraints and theme contrast are covered by `tests/design-tokens.test.ts` and run through `npm run check`.

## Folder structure

- `src/app` — App Router pages and layout (`page.tsx`, `layout.tsx`, `globals.css`)
- `src/components/ui` — reusable UI primitives
- `src/components/layout` — layout components (headers, footers, shells)
- `src/features` — feature-specific modules (`voice/dictation` holds the precision-dictation subsystem: text pipeline, recognition engine, settings store, React hook, and settings card; see `docs/VOICE-DICTATION.md`)
- `src/lib` — shared utilities and helpers
- `src/hooks` — shared React hooks
- `src/types` — shared TypeScript types
- `src/config` — application configuration
- `tests` — Vitest tests
- `docs` — project documentation

## Conversation workspace

The home page supports live chat. `src/hooks/use-workspace.ts` manages threads,
cancellation, edits, regeneration, and branching. On send, it normally posts to
`/api/chat`, which validates and rate-limits the request and streams text deltas, progress
summaries, artifacts, and usage metadata as server-sent events (SSE). Progress summaries
are not a transcript of the model's private reasoning. Ordinary chat can use an in-browser
fallback when the API is unreachable; Web Search does not silently fall back to ungrounded chat.

### Server provider selection and data flow

- Users choose between the named Kavora models (Kavora, Kavora Pro, Kavora Light). The
  server maps that choice to an upstream provider and model in `src/lib/ai/model-router.ts`.
  The upstream provider is an implementation detail and can change with availability.
- A caller-owned BYOK key takes precedence and stays single-lane. Otherwise the
  server builds its configured provider/model chain (including tier-aware failover)
  from server environment keys and the selected/primary provider. See `resolveProviderChain`
  in `src/lib/ai/engine.ts` and the credential boundary below.
- Without usable credentials, Kavora normally tries its built-in keyless cloud model
  (Pollinations). If it cannot start a live answer, the server can use its synthesizer.
  Stream metadata distinguishes `live` from `synthesizer`.
- Chat sends the current conversation history, selected tier, instructions (including
  relevant pinned memory), and any attachment text included in the message to the Kavora
  server. The server sends the prepared conversation and relevant grounding context to the
  model provider. Some turns may also send a derived topic to Wikipedia for public grounding.
- The chat API still accepts an optional per-request provider key
  (`providerConfig.apiKey`) from API clients. The product UI has no screen for entering one.
  When a request carries a key, the server uses it to authenticate that request to the
  selected provider. Server environment keys are never sent to the browser.
- Compare sends the shared prompt and per-slot model mappings to `/api/compare`. With a
  configured provider, each slot uses its own mapping; the built-in keyless lane can use
  the same cloud model for multiple tiers.

### Credential boundaries and BYOK

**Deployment-held secrets are server-only.** Service-role keys, owner-cookie signing
secrets, plugin encryption keys, provider environment keys and OAuth client secrets
never belong in client modules, `NEXT_PUBLIC_*`, URLs, logs or model context.
Only the public Supabase project URL and publishable/anon key are browser configuration.
The shared Supabase URL policy refuses insecure transports except explicit local
dev/test loopback HTTP; even deployed previews require HTTPS.

The compatibility API separately accepts a **caller-owned** per-request credential
via `providerConfig.apiKey` (or the supported BYOK headers, normalized during
validation). The caller already possesses that key; this is not a server secret
being shipped to a browser. The UI has no key-entry screen. The engine does not
persist the field, return it in SSE/tool events, or intentionally log it; it only
uses it server-to-provider for that turn. The submitting API client is responsible
for its own storage. Deploy only over HTTPS, avoid body/header capture at proxies,
and never include a key in the URL. A failed BYOK request does not fail over to
server-paid provider credentials. `KAVORA_SERVER_PROVIDERS=off` blocks server-held
model keys, not the caller's key or all keyless networking.

```mermaid
flowchart LR
  Browser[Browser / API client] -->|Same-origin request + verified JWT for plugins| Routes[Existing Next.js routes]
  CallerKey[Optional caller-owned BYOK] -->|HTTPS request body/header, not URL| Routes
  Public[Public Supabase URL + anon key] --> Browser
  Routes -->|Verified owner + proposed steps| Policy[Schema / owner / scope / risk / user approval]
  Policy -->|Allowed steps only| Executor[Bounded DAG executor]
  Secrets[Server secrets manager] -->|Service role / decrypt key| Store[Connection service + PostgREST RPCs]
  Store -->|Atomic state / tokens / audit, forced RLS + ACLs| DB[(PostgreSQL)]
  Executor -->|Owner-scoped credential handle| Store
  Store -->|Decrypted credential, server memory only| Adapter[Provider adapter / pinned MCP transport]
  Executor --> Adapter
  Adapter -->|HTTPS bearer header + socket-pinned DNS for MCP| Provider[Allowlisted provider]
  Executor -->|Redacted results / trace codes, no credentials| Routes
  Routes -->|SSE / public DTO| Browser
```

MCP uses the official SDK with a same-origin, no-redirect undici transport. Every
request validates all DNS answers and supplies an immutable snapshot to the actual
socket lookup; no second system resolver chooses an unchecked IP. Original Host,
SNI and certificate verification remain intact. Body/stream bytes and deadlines
are bounded; failed sessions are closed/evicted. Executor concurrency gates are
per process, not a distributed global quota. OAuth mutation/audit transactions
are durable SQL; tool-execution audit delivery is bounded **best-effort**, not a
lossless queue. See [testing layers](TESTING.md) and the
[rollout/incident runbook](PRODUCTION_RUNBOOK.md).

### Browser storage

Versioned workspace snapshots in `localStorage` (`kavora.workspace.v1`) include messages,
settings, and search citations. Attached text is not uploaded separately, but it becomes
part of the message on send and can be stored in the snapshot. Interrupted streams are
restored as stopped. Writes are debounced and flushed on page hide; storage failures
leave the in-memory workspace usable.

Avoid sending or storing sensitive information in a shared browser profile: workspace
snapshots in browser storage are not encrypted.

`src/components/chat` contains the editorial message canvas, safe Markdown renderer,
read-only code artifacts, responsive workbench, and composer. All visual constants live
in `src/styles/tokens.css`, `src/styles/shell.css`, `src/styles/composer.css`, and
`src/styles/chat.css`.

## Web Search

The composer's **Web Search** toggle (`ComposerDock`) sends `webSearch: true` with the
chat request. The server then runs one grounded turn in `src/lib/ai/engine.ts`
(`runWebSearchTurn`):

1. Validate the query (the user's own text, without attached-file context) and check the
   model is available. No search runs when no model can write the answer.
2. Call the provider adapter (`src/server/search/tavily.ts`, Tavily Search API `POST /search`,
   basic depth) with an 8-second timeout. The key is read from `TAVILY_SEARCH_API_KEY` on the
   server only and sent as a bearer token. The adapter sends the query, not the conversation or
   attached files. HTTP 432/433 map to `quota_exhausted`, 429 to `rate_limited`, and other
   failures to `provider_error`.
3. Normalize hits (`src/server/search/web-search.ts`): drop unsafe or malformed URLs and
   empty titles, strip markup, rank by provider position and query-term overlap, collapse
   equivalent URLs, and keep at most `MAX_WEB_SOURCES` (5).
4. Emit `search` stream events (`searching`, `synthesizing` with sources, `complete`, or
   `error` with a typed code) and stream the model answer. Snippets are supplied in an
   unnumbered, delimited, escaped, untrusted block. The model is instructed to attribute
   supported claims naturally or with descriptive links and supplement incomplete snippets
   with established background knowledge, while qualifying material uncertainty and avoiding
   invented sources or current facts. A tagged approach summary streams separately in the
   Thinking Block, and Markdown headings and lists are preserved in the answer.

Search failures or empty results never fall back to an ungrounded answer: they end in an
error state with a retry action. Searches have their own per-client budget, separate from chat.
The search provider's snippets are passed to the model provider along with the prepared
chat context. Kavora does not fetch the result pages independently. Separately, Research
Studio synthesizes submitted URLs and excerpts as supplied; it does not crawl or verify them.

Sources are stored on the assistant message (`search.sources`) and restored from
`kavora.workspace.v1`; restored in-flight searches become retryable `interrupted` errors.
Edits and retries keep the Web Search mode the turn was sent with.

Deep Research has its own route configuration and execution budget; see
[Deep Research execution budget](#deep-research-execution-budget).

Authentication: chat and web search are anonymous (rate-limited per client key) and use
the signed `kavora_owner` guest cookie only for workspace storage scoping. That cookie is
never a verified identity. Features that store third-party credentials — plugin
connections (`/api/tools` plugin actions) and cross-device settings sync — require a
verified Supabase Auth account: the account screen at `/sign-in` performs sign-in, sign-up,
and sign-out over REST with the public anon key, and sends the access token as
`Authorization: Bearer …`, which `getAuthedUser` verifies server-side against
`/auth/v1/user` with the service-role key. See
[docs/plugins/CONNECTIONS.md](plugins/CONNECTIONS.md#6-using-a-connection-from-server-code).

## Deep Research execution budget

Deep Research (`POST /api/research` with `mode: "deep-research"`) is a multi-hop run in
one HTTP invocation: up to 6 Tavily searches, up to 12 page reads, then one synthesis
call. `src/app/api/research/route.ts` therefore declares its own route-segment
configuration — `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, `maxDuration = 300` —
instead of inheriting the platform default.

- **300 s is the supported ceiling on every plan.** Vercel's Functions limits table
  specifies Hobby 300 s default and maximum, and Pro/Enterprise 300 s default with 800 s
  (1 800 s in beta) available only through per-function plan configuration. Declaring
  more than 300 would be silently clamped rather than honoured, so the route asks for the
  highest value it can actually get. The project deploys on Hobby with fluid compute and a
  300 s default function timeout, so the declared value is supported as configured.
- **The pipeline stops itself first.** `DEEP_RESEARCH_EXECUTION_LIMIT_MS` is derived from
  `maxDuration` minus a 15 s reserve. `runDeepResearch` receives that deadline and checks it
  between stages (planning, every search, every page read, before synthesis), returning a
  non-complete result that preserves the sources already read. The route aborts the run at
  the same deadline as a backstop for a stage that never settles.
- **A stopped run is never a report.** Both paths end the SSE stream with a single
  `error` frame (`research_deadline_exceeded`) carrying
  `RESEARCH_DEADLINE_EXCEEDED_MESSAGE`. The client renders it as an interrupted run, not a
  completed answer. The 15 s reserve exists precisely so this frame can be written before
  the platform terminates the invocation; a container killed without that window sends
  nothing at all.

Cost envelope: 6 searches at 10 s plus 12 page reads at 6 s plus synthesis bounded by the
provider client's 55 s ceiling is at most ~200 s of work, inside the 285 s execution
budget. A run that cannot finish in that window is reported honestly rather than allowed to
overrun.

There is no background-job path. The only durable store in the deployment is Upstash
Redis, used for rate limits and short-lived steering records; there is no job queue, worker,
or cron consumer, and the steering records expire after 15 minutes. Research runs stay
request-bound in this design. If runs must exceed the platform ceiling, that needs a real
queue plus a worker (or Vercel Workflows), which is a separate change, not a route tweak.

## Chat turn budget and the deep-reasoning cascade

A "Kavora Pro" + "Think longer" send is the slowest chat turn the product offers: the
`deep` speed plan gives it a high thinking level, an 8 192-token output cap, and lanes that
deliberate before the first token. `POST /api/chat` and its provider chain are hardened for
that shape.

- **The turn is traced, not guessed.** Every accepted turn logs `[chat] turn` with the
  composer's id (`pro`), the normalized profile id (`kavora-pro`), the think-longer and
  web-search flags, the plan tier and thinking level, the output cap, the first-token
  budget, and whether the turn is BYOK. Fixed ids, flags, and numbers only — never message
  content, upstream text, or credentials.
- **The route finishes before the platform does.** `maxDuration = 300` is the highest value
  every Vercel plan honours. `CHAT_ROUTE_BUDGET_MS` (270 s) aborts the work 30 s earlier and
  closes the stream with a typed `error` frame (`model_timeout`, "The model took too long to
  think. Please try again."). Without that window a killed function sends nothing and the
  browser reports the dropped connection as "Could not reach the server.".
- **A failed heavy lane degrades instead of failing.** `resolveProviderChain` puts the
  providers with a documented reasoning contract first, then the same providers' general
  lanes (marked `degradedReasoning`) — so one broken or overloaded reasoning model cascades
  to Groq/Gemini/OpenAI instead of ending the turn. A degraded lane is asked without any
  reasoning fields, and the visible trace says the depth was reduced. BYOK stays single-lane:
  a user's failing key never spends the server's provider quota.
- **A provider failure is diagnosable.** Every failed lane logs `[chat] provider lane failed`
  with the provider, model, failure kind (`http`, `timeout`, `network`, `aborted`,
  `reasoning_unavailable`), the exact upstream HTTP status, whether the lane was degraded,
  and whether a further lane exists. Upstream bodies and messages are never logged: a
  provider can echo the prompt or a key fragment in its error text.
- **The client reports the real cause.** A non-2xx chat response is parsed for its typed
  error, and gateway timeouts (408/504) and `model_timeout` frames render as "The model took
  too long to think. Please try again, or turn off Think longer." instead of a bare HTTP
  sentence.

`tests/api-chat-pro-think-longer.test.ts` pins the backend contract and
`tests/workspace-pro-think-longer-errors.test.tsx` the client wording.
`npm run test:pro-think:e2e` drives the real composer (Pro picker + "+" menu → Think
longer → send) in Chromium and fails on an HTTP 500, a non-SSE response, or the generic
"Could not reach the server." message.
