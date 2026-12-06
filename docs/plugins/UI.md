# Plugins UI

## Marketplace

`/plugins` is a workspace destination for GitHub, Supabase, Vercel, Linear, and Figma. The catalog supports search and category filters, responsive cards, permission-preview copy, loading/empty/error states, and a compact mobile navigation drawer. Provider marks use restrained monochrome treatments.

The marketplace must not derive connection state from the catalog. In this checkout, the frozen provider-connection API and shared frontend-safe plugin contract are not present. `src/features/plugins/ui/api.ts` therefore fails closed and surfaces an honest unavailable state; Connect never reports success, and the composer does not expose unverified accounts as selectable. No provider permissions are granted by the UI.

When the frozen API contract is available, replace the unavailable gateway implementation in `src/features/plugins/ui/api.ts` with that contract's documented calls, then render its returned connection state in the cards and turn picker. Keep contract types in their shared owner module: do not copy them into this UI. A disconnect control must require an explicit confirmation, and turn selections must only include connections and permissions the API confirms as authorized.

## Composer

The existing Plus menu includes a Plugins entry. Its compact picker links to Manage Plugins and explicitly indicates when connection state cannot be loaded. It does not change attachment, search, research, thinking, voice, dictation, model, send, or stop behavior.

## Verification

The behavior-focused UI tests are in `tests/plugins-ui/marketplace.test.tsx`. They verify provider discovery, search empty states, honest connection failures, and no selectable accounts when connection state is unknown.
