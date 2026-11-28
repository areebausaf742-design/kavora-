# Architecture

Kavora is a Next.js App Router project with TypeScript (strict) and Tailwind CSS. Source code lives in `src/` with the `@/*` import alias pointing to `src/*`.

## Design tokens and components

- `src/styles/tokens.css` is the single source for light/dark colors, typography, spacing, radii, motion, focus, shadow, and z-index values. Dark is the default; `.light` provides the light palette.
- `src/app/globals.css` imports the token file and exposes semantic Tailwind utilities through `@theme inline`. Component styling must use these utilities or reference a token with `var(--token-name)`; do not introduce raw color or pixel values in `src/components`.
- `src/components/ui` contains the shared token-backed shadcn primitives. `src/components/layout/theme-provider.tsx` configures persistent light, dark, and system themes; `ThemeToggle` is reusable but is not placed on product screens.
- `/design` is a noindex reference page for the palette, type and spacing scales, component states, and interaction tokens. Keep the home route blank unless a separate task requests a product screen.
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

The home page is a local-only conversation demo. `src/hooks/use-workspace.ts` manages
thread operations, simulated word-by-word responses, cancellation, edits, regeneration,
and branching. Rich fixtures and deterministic reply templates live in `src/lib/mock-threads.ts`.
No AI requests are made. “Thought process” traces are explicitly illustrative summaries.

Versioned snapshots use `kavora.workspace.v1` in localStorage. `src/lib/workspace-storage.ts`
validates restored data and marks interrupted streams as stopped. Writes are debounced;
page hide / background events flush the latest snapshot. A storage failure leaves the
in-memory session usable and displays a warning. Reset demo threads restores all fixtures.
Attached text files stay local; they become part of the user message on send. This is not
encrypted storage: do not attach secrets or sensitive information to the demo.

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
2. Call the provider adapter (`src/server/search/tavily.ts`, Tavily Search API `POST /search`,
   basic depth) with an 8-second timeout. The key is read from `TAVILY_SEARCH_API_KEY` on the
   server only and sent as a bearer token. HTTP 432/433 map to `quota_exhausted`, 429 to
   `rate_limited`, and other failures to `provider_error`.
3. Normalize hits (`src/server/search/web-search.ts`): drop unsafe or malformed URLs and
   empty titles, strip markup, rank by provider position and query-term overlap, collapse
   equivalent URLs, and keep at most `MAX_WEB_SOURCES` (5).
4. Emit `search` stream events (`searching`, `synthesizing` with sources, `complete`, or
   `error` with a typed code) and stream the model answer, grounded in the snippets in a
   delimited, escaped, untrusted block.

Search turns never fall back to an ungrounded answer: any failure ends in an error state
with a retry action. Searches have their own per-client budget, separate from chat.
Snippets are the only evidence used; pages are not fetched, and the UI says so.

Sources are stored on the assistant message (`search.sources`) and restored from
`kavora.workspace.v1`; restored in-flight searches become retryable `interrupted` errors.
Edits and retries keep the Web Search mode the turn was sent with.

Authentication: Kavora has no user-login layer. Web search uses the same access rules as
`/api/chat` (anonymous, rate-limited per client key).

