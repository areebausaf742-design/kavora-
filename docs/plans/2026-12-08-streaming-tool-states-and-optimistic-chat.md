# Streaming tool states + optimistic chat — spec and plan

Status: implemented on `arena/7e4e0f80-kavora`.
Tests: `tests/api-chat-tool-events.test.ts`, `tests/chat-optimistic-send.test.tsx`,
`tests/plugin-connection-lookup.test.ts`, `tests/message-list-thinking.test.tsx`,
`tests/tool-activity-storage.test.ts`, plus three new cases in
`tests/plugins-runtime/chat-context.test.ts`.

## 1. Symptom

An authenticated turn that touches a connected plugin (GitHub, Linear, Supabase,
Vercel, Figma) appears frozen: the composer shows "Working" with no explanation,
the plugin round runs before the model is even asked, and nothing on screen
changes until the first token arrives. The perceived hang has four distinct
causes:

| # | Cause | Where |
|---|-------|-------|
| A | The plugin runtime already emits typed progress events, but the chat stream never consumes them, so plugin discovery/execution is invisible to the client. | `src/app/api/chat/route.ts`, `src/lib/ai/engine.ts` |
| B | The client renders a silent placeholder between "send" and the first token; there is no named activity line ("Checking GitHub…"). | `src/components/chat/MessageList.tsx`, `MessageTurn.tsx` |
| C | The composer clears its draft only *after* `send()` returns, and `send()` is blocked by `job.current`; a slow first byte therefore looks like a dropped keystroke. There is no in-flight guard beyond `job.current` (which the local fallback path never sets) so a double Enter can dispatch twice. | `src/components/chat/ComposerDock.tsx`, `src/hooks/use-workspace.ts` |
| D | Authenticated turns perform **five** identical `GET /rest/v1/kavora_plugin_connections?owner_id=eq.…&provider=eq.…` lookups back to back (one per first-party adapter) at the start of every turn; each is a separate PostgREST round trip on the critical path to the first token. | `src/server/plugins/adapters/first-party.ts`, `src/server/plugins/runtime/orchestrator.ts` |

## 2. Invariants

1. **The SSE contract stays additive.** `tool_start` / `tool_result` frames are
   new event types; every existing consumer (`use-workspace`, speculative
   prefix filter, visual wrapper, deep research) keeps working unchanged, and a
   client that does not know the frame ignores it (`switch` default).
2. **No plugin internals leak.** A streamed tool event carries only the
   model-visible tool name, a provider id, a fixed human label, a fixed state
   (`started | succeeded | failed | skipped`) and a duration. Never arguments,
   results, tokens, owner ids, connection ids or upstream error text.
3. **Nothing a user typed is ever lost.** The composer clears the draft only
   when the host accepted the turn; a rejected send keeps the text.
4. **One turn at a time.** A second submit while a turn is in flight is refused
   synchronously and surfaces as a disabled send button (and a no-op Enter).
5. **Guest/BYOK turns are byte-for-byte unchanged.** No tool frames are emitted
   when no plugin tool ran.
6. **Connection lookup is one query per turn.** Discovery issues a single
   owner-scoped PostgREST read and fans it out to the adapters; the adapters no
   longer query independently.

## 3. Server flow (after)

```
POST /api/chat (bearer present)
  pluginMayRun → runChatPluginContext(request, text, signal, { onEvent })
        runtime.orchestrate({ owner, userMessage, signal })
          ExecutionTracer sink → onEvent(ExecutionProgressEvent)
        bridge maps step events → ChatToolActivitySink callbacks
  immediateStream:
    ': ready' frame (unchanged, still the first byte)
    plugin-context await (keep-alives continue)
    model lane with tools
      tool_calls → before each call:
        data: {"type":"tool_start","name":"plugin_github_issues_list",
               "provider":"github","label":"GitHub · List issues"}
        after each call:
        data: {"type":"tool_result","name":"plugin_github_issues_list",
               "provider":"github","state":"succeeded","durationMs":184}
      one follow-up lane without tools (unchanged)
    meta, done
```

`runChatPluginToolCall` gains an optional `onProgress` callback so the engine
can emit a start/result pair around the *real* execution (after the owner is
re-verified and the tool resolved, before/after `runtime.invoke`).

## 4. Client flow (after)

- `send()` inserts the user turn in the same `setState` that creates the
  assistant placeholder (it already did) and returns `true` synchronously;
  the composer clears the draft in that same tick.
- `useWorkspace` exposes `pendingTool` / per-message `tools` activity:
  `tool_start` appends `{ name, provider, label, state: 'running' }`,
  `tool_result` updates that entry with `state` and `durationMs`.
- `MessageList` shows a named activity line while a tool runs
  (`Checking GitHub…`) instead of the generic sweep; `MessageTurn` shows the
  same line inside the turn, plus a completed step list under "Show progress".
- The send button is disabled while `streaming` is true and Enter is ignored
  (already true); an in-flight ref guard closes the double-submit window that
  `job.current` left open on the local fallback path.

## 5. Connection-lookup optimisation

`createPluginRuntime({ listConnections })` is already injectable. The chat
bridge now supplies an owner-scoped reader that calls
`getPluginConnectionService().listConnections(ownerId, { signal })` **once** per
turn and returns one `ServerConnectionIdentity` per connected row; adapters are
consulted only for providers the store has no row for (MCP/generic), and their
availability flags are checked from the adapter itself. The store read already
selects only non-secret columns and is bounded to 16 rows; a covering
`(owner_id, provider)` index exists
(`kavora_plugin_connections_owner_provider_uidx`).

Measured effect: 5 HTTP round trips → 1 on the path before the model request.

## 6. Additional hardening found while greening

- The route's `cancel()` called `streamReader.cancel()` on a reader that a
  normal client disconnect (Stop, navigation, dropped tab) may have already
  closed; that throws **synchronously**, so the old `void …` turned every such
  disconnect into an unhandled rejection. It is now wrapped, as is
  `releaseLock()` in the `finally`.
- `runChatPluginContext` tracks announced-but-unsettled steps. A runtime that
  throws mid-discovery (or reports a start and never an end) now settles those
  steps with `failed` / `skipped`, so no frame can leave a spinner running.
  A re-started step (a retry) keeps its original announcement: one line, one
  settle.
- `runPluginToolCalls` synthesises a `tool_start` on the success path too, not
  only in the catch: an executor that reports nothing still cannot produce an
  unpaired `tool_result`.
- `useWorkspace.send()` now also refuses while `streaming` is true (the local
  fallback path never sets `job.current`), closing the last double-submit
  window. `pendingTool` is cleared on send, Stop, and stream settle.

## 7. Tests (red → green)

- `tests/api-chat-tool-events.test.ts`: a model tool round streams
  `tool_start` before `tool_result{succeeded}` before the follow-up delta;
  a failing tool streams `failed` and the answer still completes; a guest turn
  streams no tool frames; frames contain no arguments/owner/connection data.
- `tests/chat-optimistic-send.test.tsx`: the user bubble appears in the same
  tick as Send; the draft is cleared immediately; the thinking line reads
  "Kavora is thinking…" before the first token; Send is disabled in flight; a
  second submit is refused; a rejected send restores the draft.
- `tests/message-list-thinking.test.tsx`: a running tool renders
  "Checking GitHub…" and replaces the generic label; a finished tool returns
  the label to idle and is listed as a completed step.
- `tests/plugin-connection-lookup.test.ts`: one PostgREST GET per discovery,
  even with five adapters; adapters still see their own provider's rows.
- `tests/tool-activity-storage.test.ts`: a settled activity round-trips with
  label and duration; a still-`running` one restores as `skipped` (nothing is
  executing after a reload); malformed entries are dropped and durations are
  clamped; a non-list `tools` value fails validation rather than silently
  changing history.
- `tests/api-chat-tool-events.test.ts` (extra case): a `tool_start` produced
  while the tool is still running and the model is silent is published on the
  keep-alive tick — before its `tool_result` — and cancelling the response
  (how Stop reaches the route) is safe even after the upstream reader closed.
