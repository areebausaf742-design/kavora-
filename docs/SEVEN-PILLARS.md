# Kavora Seven Pillars Implementation

Kavora is positioned as: **Kavora — One intelligent workspace for thinking, creating, researching and building.** This document records the seven product pillars now represented in code, database migrations, tests and the empty-workspace experience.

The implementation keeps Kavora's warm off-white workspace identity, avoids a generic chatbot clone, and preserves the product boundary that user-facing models are only **Kavora, Kavora Pro and Kavora Light**. Do not reintroduce Provider Hub, provider-brand model names, or client-side provider secret entry screens.

## 1. Exceptional answer experience

Goal: make every answer easy to read, copy, verify and continue from.

Implemented foundation:

- Markdown rendering stays in `src/components/chat/MemoizedMarkdown.tsx` with token-backed prose, safe link handling and mobile-safe table overflow.
- Code blocks keep copy controls, language treatment, overflow handling and accessible button targets.
- Source citations continue to map inline citation pills to source cards.
- New durable table: `kavora_message_provenance`, keyed by owner, message and source index, stores title, URL, domain, snippet, quote and retrieval time.
- Reasoning policy is explicit in `src/features/pillars/pillar-registry.ts`: Kavora may show progress summaries or research progress, but it never exposes private chain-of-thought.

Validation:

- `tests/agent4-visual-markdown-gallery.test.ts` covers citation and compact source presentation.
- `tests/seven-pillars.test.ts` covers the new reasoning policy and provenance migration.

## 2. Better conversation management

Goal: make chat history feel like a workspace, not a flat log.

Implemented foundation:

- Sidebar actions already support search, rename, pin and delete.
- User prompts can be edited and assistant responses can be regenerated.
- Assistant responses expose branch actions.
- New durable tables:
  - `kavora_conversation_spaces` for future named spaces/folders and pinned thread groups.
  - `kavora_thread_branches` for parent thread, branched-from message and child thread relationships.

Validation:

- Branch and conversation-store contracts are covered by the migration assertions in `tests/seven-pillars.test.ts`.
- Existing workspace tests continue to protect retries and mode preservation.

## 3. Powerful multimodal capabilities

Goal: let documents, images and voice work inside the same Kavora workspace.

Implemented foundation:

- Voice and dictation remain first-class modules in `src/features/voice` and the settings screens.
- New durable table: `kavora_multimodal_assets` for owner-scoped file metadata, MIME type, size, thread/message linkage, extracted text and extraction status.
- The table supports `pending`, `ready`, `unsupported` and `failed` extraction states, so UI can distinguish an unsupported file from a broken one.

Validation:

- `tests/seven-pillars.test.ts` asserts the multimodal table exists, has RLS enabled and is service-role only.

## 4. Intelligent model experience

Goal: keep model choice simple for users while letting the product route intelligently.

Implemented foundation:

- The only public model names stay `kavora`, `pro` and `light` in code.
- `selectKavoraTier` chooses:
  - `light` for low-latency tasks.
  - `pro` for research, files or long context.
  - `kavora` for ordinary tasks.
  - An explicit valid user tier always wins.
- New durable table: `kavora_model_routing_events` records requested tier, selected tier, task signals, fallback reason and latency without storing upstream provider names.

Validation:

- `tests/seven-pillars.test.ts` verifies tier selection and rejects external provider names as user-facing choices.

## 5. Research mode

Goal: make web research reliable, inspectable and honest when incomplete.

Implemented foundation:

- Web Search and Deep Research already keep sources on assistant messages.
- Verified claims continue to render in the chat surface where available.
- New durable table: `kavora_research_reports` stores topic, status, summary, sources, verified claims and follow-up questions.
- The report status model supports `draft`, `running`, `partial`, `complete` and `error`, matching Kavora's existing principle that a stopped run must not be presented as a finished report.

Validation:

- Existing Deep Research tests protect run status and source handling.
- `tests/seven-pillars.test.ts` asserts the research report table and JSON array constraints are present.

## 6. Personalization

Goal: make Kavora adapt to the user while keeping control obvious.

Implemented foundation:

- Settings already include response style, defaults for thinking/search modes and personalization screens.
- Memory Vault remains user-controlled.
- New durable table: `kavora_user_memory_preferences` stores owner-scoped custom instructions, response style, default Web Search, default Deep Research, default extended thinking and whether memory is enabled.
- Custom instructions are capped at 8,000 characters to match the existing workspace storage limit.

Validation:

- Existing settings tests cover settings schema behaviour.
- `tests/seven-pillars.test.ts` asserts the preference table and response-style constraint.

## 7. AI integrations

Goal: create a safe registry for workflow connections without cluttering the chat UI or exposing secrets.

Implemented foundation:

- New durable table: `kavora_integration_connections` supports `make`, `google`, `notion` and generic `workflow` providers.
- It stores provider, status, scopes, metadata and last error only.
- Secrets are intentionally not stored in this table and must remain server-side.
- Status values are `disconnected`, `connected`, `paused` and `error`.

Validation:

- `tests/seven-pillars.test.ts` checks all integration providers are represented in the migration and registry.

## Database and security model

All new tables:

- Enable row-level security.
- Revoke direct `public`, `anon` and `authenticated` access.
- Grant access only to `service_role` and `postgres`.
- Use `owner_id` because Kavora's current durable workspace model is anonymous-owner scoped rather than login-user scoped.

This keeps the browser from reading or writing these records directly. Server routes can adopt the tables incrementally without changing the security boundary.

## Empty workspace experience

`WelcomeGreeting` now shows the product positioning and a seven-pillar capability rail below the greeting. This makes the empty state communicate Kavora's identity as a workspace for thinking, creating, researching and building, rather than another blank chatbot clone.

## Validation checklist

Run before merge:

1. `npm run typecheck`
2. `npm run lint`
3. `npm test -- tests/seven-pillars.test.ts`
4. `npm run test`
5. `npm run build`
6. `npm run check`

CI runs the full check path on the pull request. Review the generated diff before merging, especially the Supabase migration and the welcome-screen layout on mobile.
