# Kavora

Kavora is a professional AI workspace for live chat, web search, and side-by-side model comparisons.

## Requirements

- Node.js 24 LTS (see `.nvmrc`)
- npm

## Setup

```bash
npm install
npm run dev
```

## Live chat and provider keys

Chat uses the server's live `/api/chat` stream. Configure a provider in Provider Hub or
with a server environment key; otherwise Kavora tries a built-in keyless cloud model.
Browser-entered API keys are session-only by default. **Remember key on this device**
opts in to unencrypted browser storage, and **Delete saved key** removes the browser copy.
See [Architecture](docs/ARCHITECTURE.md) for what chat and search send to upstream services.

## Web Search (optional)

The composer's **Web Search** toggle answers from current web results. It needs a Brave
Search API key on the server: copy `.env.example` to `.env.local` and set
`BRAVE_SEARCH_API_KEY`. Without it, Web Search reports that it is not configured and
ordinary chat is unaffected.

## Scripts

- `npm run dev` — start the development server
- `npm run build` — build for production
- `npm run start` — start the production server
- `npm run lint` — run ESLint
- `npm run typecheck` — run TypeScript checks (`tsc --noEmit`)
- `npm run test` — run tests with Vitest
- `npm run format` — format code with Prettier
- `npm run format:check` — check formatting with Prettier
- `npm run check` — run typecheck, lint, test, and build in order
