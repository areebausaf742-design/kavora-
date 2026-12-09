# Think Longer & Listen (Voice) Performance and Accuracy Spec

## Architectural Constraints (`AGENTS.md`)
1. **Zero New Routes**: No new files or routes under `src/app/api/**`. Server-side Groq Whisper transcription is multiplexed onto `POST /api/tools` (`src/app/api/tools/route.ts`) with full same-origin, rate-limit, size-limit, `Cache-Control: no-store`, and `KAVORA_SERVER_PROVIDERS` kill-switch enforcement.
2. **Zero Secret Leakage**: `GROQ_API_KEY` (and any `*_API_KEY`) remains strictly server-only, never exposed via `NEXT_PUBLIC_*`, error bodies, or logs.
3. **CSP & Next.js 16 Compatibility**: `@ricky0123/vad-web` ONNX/Worklet assets are self-hosted in `public/vad/` (`'self'`), and `'wasm-unsafe-eval'` is added to `script-src` in `src/proxy.ts` without introducing `'unsafe-eval'` in production.

## Task 1 & 3 — Ultra-Fast 'Listen' (Groq Whisper + `@ricky0123/vad-web` + Optimistic UI)
1. **Server-Side Groq Whisper (`POST /api/tools`)**:
   - Accepts `multipart/form-data` (`action=voice.transcribe`, `audio` Blob/File, optional `language`, optional `prompt` vocabulary hint) or JSON `{ action: 'voice.transcribe', audioBase64, mimeType, language?, prompt? }`.
   - Enforces `isSameOriginRequest`, `toolsRateLimiter` (30/min per client), `isServerProvidersEnabled()`, strict audio size ceiling (`<= 12 MiB`), and audio MIME allowlist (`audio/wav`, `audio/webm`, `audio/ogg`, `audio/mpeg`, `audio/mp4`).
   - Forwards audio to `https://api.groq.com/openai/v1/audio/transcriptions` with `model: 'whisper-large-v3-turbo'` and `response_format: 'json'` using server-side `GROQ_API_KEY`.
   - Returns `{ ok: true, action: 'voice.transcribe', text, model: 'whisper-large-v3-turbo', durationMs }` and never leaks upstream bodies or API keys on failure.
2. **Client-Side VAD (`@ricky0123/vad-web`)**:
   - Uses `MicVAD` (`@ricky0123/vad-web`) with Silero VAD (`silero_vad_legacy.onnx` + `vad.worklet.bundle.min.js` + ONNX WASM from `/vad/`) to detect speech start, live RMS waveform level, and speech end (`onSpeechEnd(audio: Float32Array)`).
   - Encodes 16 kHz mono PCM `Float32Array` to compact 16-bit PCM WAV (`utils.encodeWAV(audio, 1, 16000, 1, 16)`) and immediately uploads to `POST /api/tools` when the speaker pauses — no manual 'Stop' click required.
   - Falls back cleanly to browser `SpeechRecognition` when WebAudio/MediaDevices/VAD is unavailable (including existing jsdom `FakeRecognition` tests) or if server Whisper is unconfigured (`503`).
3. **Optimistic Voice UI (`ComposerDock` + `DictationBar`)**:
   - Immediately upon `onSpeechEnd`, transitions the composer voice surface into an optimistic transcribing state (`status === 'transcribing'`) so perceived latency is zero.
   - As soon as Groq Whisper resolves, shapes the transcript via Kavora's faithful dictation pipeline (`processDictatedSegment`), populates the composer input optimistically, and automatically fires `onSend(...)` to submit the chat turn without clicking 'Stop' or 'Send'.

## Task 2 — Ultra-Fast & Accurate 'Think Longer' (`extendedThinking`)
1. **Prompt Caching & Fast Reasoning Failover / Watchdog Alignment**:
   - Static system instructions and plugin tool definitions are ordered deterministically ahead of dynamic per-turn evidence/user context so prefix-caching providers (OpenAI/Groq/NVIDIA/Gemini) achieve high KV-cache hit rates.
   - Anthropic requests on `extendedThinking` attach `cache_control: { type: 'ephemeral' }` to the static system block and final tool definition; OpenAI-compatible reasoning lanes attach a deterministic `prompt_cache_key` hash of the static prefix where supported (`openai`, `openrouter`).
   - Reasoning lanes honor `firstTokenMs` (`35_000 ms`) instead of inflating to `60_000 ms`, allowing slow/hung reasoning providers to fail over quickly.
   - Client SSE stream reader (`use-workspace.ts`) resets the first-byte / idle watchdogs when server SSE keep-alive frames (`: ready`, `: ping`) arrive, and allows a `90_000 ms` idle window during `extendedThinking` so deep reasoning never prematurely aborts with `"The server took too long to respond."`.
2. **Parallel DAG Tool Execution**:
   - Both `runReActLoop` (server tools) and `runPluginToolCalls` (model-requested plugin tools) plan execution stages with `computeDagStages` (`src/server/orchestrator/dag-runner.ts`) and execute independent calls concurrently via `Promise.all` per stage while preserving deterministic output order and `tool_start` / `tool_result` SSE framing.
3. **Strict JSON Structured Output (`response_format: { type: 'json_object' }`)**:
   - When `extendedThinking` is active on final answer synthesis (no tool definitions in the round), `streamProvider` / `streamBuiltInFreeProvider` enforce structured JSON output (`response_format: { type: 'json_object' }` for OpenAI-compatible/Groq/OpenRouter/built-in; `responseMimeType: 'application/json'` + `responseSchema` for Gemini) with a strict `{"thought": string, "answer": string}` schema.
   - If an upstream model rejects `response_format` with HTTP 400/422, `streamProvider` retries once without `response_format` transparently.
   - `ThoughtStreamInterceptor` (and/or structured JSON stream unwrapper) incrementally streams `"thought"` string characters as `thought_delta` + `thought_end` and `"answer"` string characters as `text_delta`, while remaining 100% compatible with `<thought>...</thought>` and plain-text streams on ordinary or degraded turns.
