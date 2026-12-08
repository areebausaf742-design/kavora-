# Raw chain-of-thought streaming — spec and plan

Status: implemented on `arena/a94fc3d6-kavora`.
Tests: `tests/thought-stream-parser.test.ts`, `tests/api-chat-thought-stream.test.ts`,
`tests/thought-delta-workspace.test.ts`, `tests/thinking-block.test.tsx`,
`tests/thought-message-persistence.test.ts`.

## 1. Symptom

Every turn that deserves deliberation (complex questions, tool work) hides it:
the user stares at "Kavora is thinking…" until the first answer token appears,
then reads a polished answer with no visibility into how the model got there.
Arena and DeepSeek-R1 show the opposite: the raw internal reasoning streams
live, token by token, before the answer. This change makes that real — the
actual token stream, not a fake loader.

## 2. Invariants

1. **The SSE contract stays additive.** New frame types ride the existing
   `/api/chat` stream:
   - `{"type":"thought_delta","content":"…"}` — raw reasoning tokens (text
     between the model's `<thought>` and `</thought>` tags).
   - `{"type":"thought_end"}` — exactly one when a thought block closes (also
     emitted at stream end if the model died mid-thought).
   - `{"type":"text_delta","content":"…"}` — answer text that follows a thought
     block. Turns that never think keep the original `delta` frames
     byte-for-byte, so every existing consumer and test is untouched.
2. **No fake progress.** The ThinkingBlock renders exactly the tokens the model
   produced. Pacing smooths presentation only; nothing is invented.
3. **Tags never leak.** `<thought>` / `</thought>` markers are consumed by the
   stream interceptor and never reach the answer text or the thought text.
   A tag split across chunk boundaries is reassembled; a tag fragment the
   stream never completes is rendered as literal text.
4. **Prompt gating.** The `<thought>` protocol instruction is added to the
   system prompt only for deep-tier turns (complex queries, extended thinking,
   Pro) and turns where plugin tools are sent to the model. Simple turns stay
   slim and fast.
5. **Auto-collapse.** While `thought_delta` flows the block is expanded, live,
   and auto-scrolled. On `thought_end` (or the first answer token / stream end)
   it collapses to "Thought for N seconds" and the clean Markdown answer
   renders below it.
6. **Persistence is lossless for stored turns.** The raw transcript
   (`message.thought`) and its duration (`message.thoughtMs`) round-trip
   through localStorage and the threads API (optional JSONB fields — no
   schema migration).

## 3. Server flow (after)

```
POST /api/chat
  planSpeed(...)                         → tier deep ⇒ system prompt += THOUGHT_PROTOCOL_PROMPT
  pluginTools.length > 0                 → modelRequest prompt += THOUGHT_PROTOCOL_PROMPT
  createChatStream(...)                  → engine SSE (delta / tool_* / meta / done …)
  ThoughtStreamInterceptor (new)         → rewrites each delta:
        before <thought>            → {"type":"delta"}      (unchanged turn) or {"type":"text_delta"}
        between <thought>…</thought> → {"type":"thought_delta"}
        on </thought>               → {"type":"thought_end"}
        after </thought>            → {"type":"text_delta"}
```

The interceptor is a pure byte→byte class (`src/lib/ai/thought-stream.ts`) so
the route stays a thin pump and the parser is unit-testable in isolation.

## 4. Client flow (after)

```
readSseStream (use-workspace)
  thought_delta → message.thought  += content   (rAF-coalesced)
  thought_end   → message.thoughtMs = elapsed ms
  text_delta    → normalized to the existing delta path (prefix filter, content)
  delta         → unchanged
MessageTurn
  thought streaming  → <ThinkingBlock> expanded, mono grey stream, auto-scroll
  thought ended      → <ThinkingBlock> collapsed ("Thought for N seconds"),
                       prose answer streams below
```

## 5. System prompt (verbatim, deep/tool turns only)

> Before answering, you must think step-by-step. Enclose your internal
> reasoning inside <thought> and </thought> tags. After the closing tag,
> provide your final answer.
