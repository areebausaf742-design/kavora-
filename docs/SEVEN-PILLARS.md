# Kavora Seven Pillars

Kavora is one intelligent workspace for thinking, creating, researching and building. The seven pillars are implemented as product services and durable owner-scoped records, not as marketing cards on the empty chat screen.

## Architecture

| Pillar | Existing product surface | New implementation |
| --- | --- | --- |
| Answer experience | Markdown renderer, code copy actions, source cards | Provenance normalization, protocol validation and durable provenance records |
| Conversation management | Thread sidebar, search, rename, pin, edit, retry and branch controls | Pure tested operations for search, organization, branch, edit and regenerate; spaces and branch persistence |
| Multimodal | Composer attachment control, voice and RAG routes | File type/size validation, asset classification, extracted-text question context and durable asset metadata |
| Model intelligence | Kavora, Kavora Pro and Kavora Light selector | Health-aware product-tier selection, comparison and automatic fallback without provider exposure |
| Research mode | Web search and Deep Research engine | Source deduplication, verification, structured report output and follow-up generation |
| Personalization | Memory Vault, custom instructions and response style | Sanitized profiles, explicit memory control and prompt composition |
| Integrations | Tool routes | Make.com, Google, Notion and HTTPS webhook connection contracts with secret redaction |

## Workspace API

`/api/workspace/[resource]` supports owner-scoped `GET`, `POST` and `DELETE` for:

- `spaces`
- `branches`
- `provenance`
- `assets`
- `research`
- `routing`
- `personalization`
- `integrations`

Writes use the existing signed owner cookie, same-origin protection, distributed rate limits and server-side Supabase service role. New tables keep RLS enabled and revoke browser roles.

## UI decision

The seven feature cards and positioning paragraph were removed from `WelcomeGreeting`. The empty workspace is intentionally quiet again: it contains the greeting and composer, while capabilities appear only when the user invokes them.

## Security

- Provider credentials never appear in user-facing model data.
- Source URLs accept HTTP or HTTPS only.
- Webhooks require HTTPS and reject loopback hosts.
- Integration responses strip token, secret, password and API-key fields.
- Files are limited to known document/image/audio types and 25 MB.
- Workspace records are owner-scoped server-side.

## Validation

Run:

```bash
npm run typecheck
npm run lint
npm run test
npm run build
```

The functional test suite is `tests/seven-pillars-functional.test.ts`. Migration contracts remain covered by `tests/seven-pillars.test.ts`.
