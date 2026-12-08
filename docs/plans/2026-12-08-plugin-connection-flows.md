# Plugin Connection Flows — Spec (Supabase PAT + unimplemented providers + failure feedback)

Status: implementing (branch `arena/c304961d-kavora`)

## Problem

The Plugins marketplace renders a `Connect` button for all five providers. Only GitHub
has a working OAuth backend. Clicking `Connect` on Supabase, Vercel, Linear or Figma
appears to do nothing:

- Supabase, Vercel, Linear and Figma all start a **browser redirect** OAuth flow; for
  Supabase the product does not expose a standard "authorize this app" redirect that
  fits Kavora's model (a Personal Access Token is the supported path), and the Vercel /
  Linear / Figma backends are not wired up end to end yet. The `Connect` click posts to
  `/api/tools`, the server answers `503 PROVIDER_NOT_CONFIGURED`, and the redirect never
  happens — the button looks dead.
- Any start failure is rendered only inside the page-level error banner, which is easy to
  miss after a click on a card.

## Behaviour contract

1. **Supabase uses a Personal Access Token (PAT).**
   - `GET action=plugin.connections.list` reports, per provider, `authFlow`
     (`oauth2_authorization_code` | `personal_access_token`) and
     `connectionMode` (`oauth` | `pat` | `unavailable`).
   - Clicking `Connect` on Supabase opens an inline modal (never a new page, never a
     browser prompt) that asks for the `Supabase Access Token`.
   - The token is POSTed as `action: "plugin.connection.pat"` with
     `{ provider: "supabase", accessToken }`. It travels only in the request body over
     the same-origin `/api/tools` POST, is never placed in a URL, never logged, and is
     never returned by any endpoint.
   - The server verifies the token against the Supabase Management API
     (`GET https://api.supabase.com/v1/organizations`, falling back to
     `GET /v1/projects` for scoped tokens) **before** storing anything, so a bad token is
     rejected with a safe `401`/`502` error instead of being persisted.
   - The verified token is encrypted with the **same AES-256-GCM envelope, key, and AAD
     (`kavora:plugin:v1:access_token:<owner>:supabase`)** used by GitHub and written to
     `public.kavora_plugin_connections` through `kavora_upsert_plugin_connection`.
     Connections are stored with no refresh token, `status = connected`, and
     `account.metadata.authMethod = "personal_access_token"`.
   - Connecting again replaces the stored token (upsert), so a rotated PAT is a
     reconnect rather than a duplicate row.
   - `plugin.connection.refresh` for a PAT connection fails with `REFRESH_UNSUPPORTED`
     (there is nothing to refresh); the UI never offers `Refresh` for it.
   - `plugin.connection.start` with `provider: "supabase"` is rejected with
     `VALIDATION_ERROR` so no client can start a half-supported redirect flow.

2. **No Connect button may be a dead end.**
   - Every provider descriptor now reports `connectionMode`
     (`oauth` | `pat` | `unavailable`) and `implemented`.
   - Investigation on this branch found the Vercel, Linear and Figma adapters **and** the
     shared `/api/tools` callback route are already implemented and covered by end-to-end
     tests. What actually breaks in production is the _deployment_: without
     `KAVORA_PLUGIN_<PROVIDER>_CLIENT_ID/SECRET` the start call answers
     `503 PROVIDER_NOT_CONFIGURED` and the browser never redirects, so the button appears
     dead. Those providers are therefore disabled (not deleted) when the listing reports
     `configured: false` for their OAuth mode.
   - A disabled action is labelled `Coming soon` and carries the tooltip
     "Coming soon — OAuth credentials for <provider> are not configured on this deployment."
     It is a real `disabled` button, so a click can never post anything.
   - If a future adapter is genuinely not implemented, the registry flag
     (`implemented: false` → `connectionMode: 'unavailable'`) disables it the same way and
     the server refuses `plugin.connection.start` with `503 PROVIDER_NOT_IMPLEMENTED`.
   - To enable Vercel / Linear / Figma today, set their OAuth client credentials and
     restart: the same shared callback route handles all of them.

3. **Failures are surfaced as toasts, not silence.**
   - Every connect / PAT / refresh / disconnect failure raises a `sonner` toast whose
     text is the safe server message (e.g. "OAuth credentials for github are not
     configured on this deployment.") plus a hint for well-known codes
     (`PROVIDER_NOT_CONFIGURED`, `AUTH_UNAVAILABLE`, `UNAUTHENTICATED`).
   - The existing in-page banner stays as the persistent record; the toast is the
     immediate feedback. Tokens are never included in toast text.

## Tests

- `tests/plugins-connections/pat-connections.test.ts` — PAT happy path (encrypt + upsert,
  no plaintext anywhere), invalid/revoked token rejection, missing-encryption failure,
  unsupported provider rejection, and that `start` refuses Supabase PAT providers.
- `tests/plugins-connections/provider-implementation.test.ts` — registry
  `connectionMode`/`implemented` flags, `503 PROVIDER_NOT_CONFIGURED` for OAuth providers
  without credentials, and `503 PROVIDER_NOT_IMPLEMENTED` for adapters marked unimplemented.
- `tests/plugins-ui/connection-flows.test.tsx` — Supabase modal flow, disabled
  Coming soon buttons for Vercel/Linear/Figma, and toast on connect failure.
