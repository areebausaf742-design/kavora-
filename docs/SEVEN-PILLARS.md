# Kavora Seven Pillars

Kavora is one intelligent workspace for thinking, creating, researching and building. This implementation keeps the empty workspace quiet and moves the seven pillars into typed product services, server persistence, database migrations and tests.

## Product boundary

Do not reintroduce Provider Hub. User-facing model names remain Kavora, Kavora Pro and Kavora Light. Provider names, credentials and fallback internals stay behind the product layer.

## What shipped

| Pillar | Product implementation | Durable storage |
| --- | --- | --- |
| Exceptional answer experience | Provenance normalization, safe source URL validation, code/table/citation capability contracts and reasoning-summary policy that never exposes private chain-of-thought | `kavora_message_provenance` |
| Better conversation management | Search, rename, pin, organize, branch, edit and regenerate helpers for thread state | `kavora_conversation_spaces`, `kavora_thread_branches` |
| Powerful multimodal capabilities | Document/image/audio classification, 25 MB file validation and extracted-text question context | `kavora_multimodal_assets` |
| Intelligent model experience | Health-aware selection across Kavora, Kavora Pro and Kavora Light, comparison rows and fallback ordering | `kavora_model_routing_events` |
| Research mode | Source verification, deduplication, confidence-filtered findings, structured report output and follow-up questions | `kavora_research_reports` |
| Personalization | Sanitized custom instructions, response style, preferred language and explicit memory-off behavior | `kavora_user_memory_preferences` |
| AI integrations | Make.com, Google, Notion and external workflow contracts with credential redaction and HTTPS webhook validation | `kavora_integration_connections` |

## Workspace API

`/api/workspace/[resource]` supports owner-scoped `GET`, `POST` and safe `DELETE` for id-backed resources.

Resources:

- `spaces`
- `branches`
- `provenance`
- `assets`
- `research`
- `routing`
- `personalization`
- `integrations`

The route uses the signed owner cookie, same-origin write protection, distributed rate limits and server-side Supabase service-role access. Browser roles are revoked in the migration and RLS stays enabled.

## UI decision

The seven feature cards and the positioning paragraph were removed from `WelcomeGreeting`. The empty workspace now stays minimal: greeting first, composer next. The features exist as product behavior and persistence rather than a marketing rail on the home screen.

## Security checks

- Source URLs accept HTTP and HTTPS only.
- Webhook endpoints require HTTPS and reject loopback hosts.
- Integration responses strip token, secret, password and API-key fields.
- File inputs are limited to supported document, image and audio MIME types and 25 MB.
- Workspace data is owner-scoped server-side.
- Supabase tables revoke direct `public`, `anon` and `authenticated` access.

## Validation

Run the full gate before merge:

```bash
npm run check
```

Targeted coverage:

```bash
npm run test -- tests/seven-pillars.test.ts tests/seven-pillars-functional.test.ts
```

The contract suite verifies the seven phases, migration security, product model names, hidden private reasoning, quiet welcome screen and behavior for conversation management, provenance, multimodal input, routing, research, personalization and integrations.
