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
