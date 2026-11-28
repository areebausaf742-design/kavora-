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
- `src/features` — feature-specific modules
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

- The server checks the requested provider and browser-supplied API key first. A selected
  provider without a browser key can use its server environment key. If no provider is
  selected, the server checks the supported provider environment keys in registry order.
- Without usable credentials, Kavora normally tries its built-in keyless cloud model
  (Pollinations). If it cannot start a live answer, the server can use its synthesizer.
  Stream metadata distinguishes `live` from `synthesizer`.
- Chat sends the current conversation history, selected tier, instructions (including
  relevant pinned memory), and any attachment text included in the message to the Kavora
  server. The server sends the prepared conversation and relevant grounding context to the
  model provider. Some turns may also send a derived topic to Wikipedia for public grounding.
- Bring-your-own-key (BYOK) requests send the key to Kavora's API, which uses it to
  authenticate to the selected model provider. Provider Hub verifies a user-entered key
  directly with that provider from the browser; server-key verification instead goes
  through Kavora's API. Server environment keys are not sent to the browser.
- Compare sends the shared prompt and per-slot model mappings to `/api/compare`. With a
  configured provider, each slot uses its own mapping; the built-in keyless lane can use
  the same cloud model for multiple tiers.

### Browser storage

Versioned workspace snapshots in `localStorage` (`kavora.workspace.v1`) include messages,
settings, and search citations. Attached text is not uploaded separately, but it becomes
part of the message on send and can be stored in the snapshot. Interrupted streams are
restored as stopped. Writes are debounced and flushed on page hide; storage failures
leave the in-memory workspace usable.

Provider selection and model mappings use `localStorage` (`kavora.providers.v1`). BYOK keys
are kept in the tab's `sessionStorage` by default (or in memory if it is unavailable) and
can survive a reload in that tab. Only **Remember key on this device** persists a provider's
key to `localStorage`. Keys saved in either browser storage area are **not encrypted**.
Existing local keys without opt-in are moved into the session and removed from
`localStorage` when provider settings are first read. Unchecking Remember moves the key
back into the current session; **Delete saved key** removes it from local storage and the
current session without revoking it with the provider. Avoid sending or storing sensitive
information in a shared browser profile.

`src/components/chat` contains the editorial message canvas, safe Markdown renderer,
read-only code artifacts, responsive workbench, and composer. All visual constants live
in `src/styles/tokens.css` and `src/styles/workspace.css`. The `/design` route demonstrates
the same monochrome-first palette and retains semantic colors for statuses.

## Web Search

The composer's **Web Search** toggle (`ComposerDock`) sends `webSearch: true` with the
chat request. The server then runs one grounded turn in `src/lib/ai/engine.ts`
(`runWebSearchTurn`):

1. Validate the query (the user's own text, without attached-file context) and check the
   model is available. No search runs when no model can write the answer.
2. Call the provider adapter (`src/server/search/brave.ts`, Brave Web Search API) with an
   8-second timeout. The key is read from `BRAVE_SEARCH_API_KEY` on the server only.
   The adapter sends the query, not the conversation or attached files. The separate
   [Tavily migration](https://github.com/areebausaf742-design/kavora-/pull/45) replaces Brave
   with `POST https://api.tavily.com/search` in basic search mode and uses the server-only
   `TAVILY_SEARCH_API_KEY`. It sends the same query to Tavily and normalizes the resulting
   snippets through the same search pipeline. Until that migration ships, use the Brave key.
3. Normalize hits (`src/server/search/web-search.ts`): drop unsafe or malformed URLs and
   empty titles, strip markup, rank by provider position and query-term overlap, collapse
   equivalent URLs, and keep at most `MAX_WEB_SOURCES` (5).
4. Emit `search` stream events (`searching`, `synthesizing` with sources, `complete`, or
   `error` with a typed code) and stream the model answer, grounded in the snippets in a
   delimited, escaped, untrusted block.

Search turns never fall back to an ungrounded answer: any failure ends in an error state
with a retry action. Searches have their own per-client budget, separate from chat.
The search provider's snippets are passed to the model provider along with the prepared
chat context. Kavora does not fetch the result pages independently. Separately, Research
Studio synthesizes submitted URLs and excerpts as supplied; it does not crawl or verify them.

Sources are stored on the assistant message (`search.sources`) and restored from
`kavora.workspace.v1`; restored in-flight searches become retryable `interrupted` errors.
Edits and retries keep the Web Search mode the turn was sent with.

Authentication: Kavora has no user-login layer. Web search uses the same access rules as
`/api/chat` (anonymous, rate-limited per client key).
