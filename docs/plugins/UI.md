# Plugins UI

## Marketplace

`/plugins` is a workspace destination for GitHub, Supabase, Vercel, Linear, and Figma. The catalog supports search and category filters, responsive cards, permission-preview copy, loading/empty/error states, and a compact mobile navigation drawer. Provider marks use restrained monochrome treatments.

The marketplace does not derive connection state from the provider catalog. It loads the authenticated user's snapshot from `GET /api/tools?action=plugin.connections.list`; a successful response with `connections: []` is a normal disconnected state and renders **Not connected** plus an enabled **Connect** button for configured providers. Authentication and storage failures remain visible and retryable instead of being confused with an empty list.

Connect posts `plugin.connection.start` to the existing hardened `/api/tools` route. The server constructs the provider authorization URL and exact callback URI; client code never constructs a callback or handles OAuth credentials. A disconnect control requires explicit confirmation, and turn selections include only connections and permissions the API confirms as authorized.

## Composer

The existing Plus menu includes a Plugins entry. Its compact picker shows each connected provider with its logo and a check mark, links to Manage Plugins, retries a failed listing once, and clearly distinguishes a failed listing, a signed-out account, and an empty connection list. It does not change attachment, search, research, thinking, voice, dictation, model, send, or stop behavior.

## Verification

The behavior-focused UI tests are in `tests/plugins-ui/marketplace.test.tsx`. They verify provider discovery, search empty states, empty-list disconnected states, honest connection failures, and no selectable accounts when connection state is unknown. For browser verification, start the app with `npm run dev`, then run `npm run test:plugins:e2e`; the script intercepts API/GitHub requests, verifies the exact callback URI, and writes an ignored screenshot under `artifacts/plugins-playwright/`.
