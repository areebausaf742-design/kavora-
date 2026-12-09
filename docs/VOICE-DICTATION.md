# Voice dictation

Kavora's voice input turns speech into precise, faithful text in the composer. This document covers the design, the research it is based on, and the failure modes the implementation defends against.

## The faithful-transcript policy

Research on voice input for LLMs (e.g. "Should We Type or Talk to LLM Agents?", USC / Santa Monica College, 2026) measured that spoken prompts hurt model accuracy roughly 3x more than typos, and that **the largest, cheapest-to-fix harm is the rewriting layer**: dictation tools that reformat, restructure, or "clean up" speech destroy the relationships between facts the model depends on. The guidance from that work: _do not reformat or restructure what the user said; strip disfluency minimally and leave homophones alone._

Kavora therefore never rewrites a transcript. The pipeline only:

1. Converts **spoken dictation commands** into punctuation, newlines, or deletions ("new line", "full stop", "comma", "question mark", "delete that", "delete last word"; Hindi equivalents: "नई लाइन", "पूर्ण विराम", "अल्प विराम", "प्रश्न चिह्न", "यह हटाएं").
2. **Minimally strips hesitation fillers** — `um`, `uh`, `er`, `hmm`, `mm` — and nothing else. Words like "like" and "you know" stay, because they can carry meaning.
3. Corrects **near-miss spellings of custom vocabulary** the user added (bounded edit distance: 1 for terms ≥5 letters, 2 for ≥9; exact-match-only for short terms; spans inside paths/URLs/emails/code are never touched).
4. Applies **sentence capitalization** the recognizer missed (segment starts and post-`.?!` positions; never lowercases anything).
5. Optionally (opt-in setting) adds a terminal period when a committed segment ends mid-sentence.

## Session mechanics

`src/features/voice/dictation/dictation-engine.ts` implements what the Web Speech API leaves undefined (per MDN and field guides):

- **Auto-restart loop.** Chrome ends recognition sessions on its own — after silence and periodically even in `continuous` mode. The engine restarts in `onend` unless the user stopped.
- **Quiet-restart budget.** Restarts that produce no speech increment a counter; a dead microphone cannot loop forever (bounded by `maxQuietRestarts`, then a typed `silent-session` error).
- **Rapid-empty budget.** Chrome for Android ends broken sessions almost immediately (`onend` right after `start`, no results). Four consecutive sessions that end within 3 s without hearing anything give up right away with a `silent-session` error instead of faking "Listening" for minutes.
- **`resultIndex` iteration.** `event.results` is cumulative; results are read from `event.resultIndex` so finalized text never duplicates.
- **Watchdog.** If events stop entirely (a documented silent failure mode), the engine force-restarts a bounded number of times, then errors. The watchdog re-arms after every restart — leaving it disarmed after the first silent death would strand the UI in a fake "Listening" state (regression-pinned in `voice-dictation-engine.test.ts`).
- **Confidence tracking.** Per-segment confidence is collected for the session; below the 0.55 floor with alerts on, the live bar shows a "Check wording" hint.
- **Error mapping.** `not-allowed` → permission, `audio-capture` → microphone, `network` → network, `language-not-supported` → language (fatal — restarting with an unsupported language can never succeed); `no-speech`/`aborted` are recoverable and never end the session. Every fatal code surfaces a toast in the composer and reverts the button to its default state.

## User experience

- **Live caption bar** (`DictationBar`): waveform driven by a real microphone level meter (`getUserMedia` + `AnalyserNode`, best-effort — recognition continues if the meter fails), the interim caption (`dir="auto"` for mixed-language sessions), a low-confidence hint, and one stop control. Pattern reference: ChatGPT Live Dictation (waveform + text) and Claude Code's inline voice bar. **Handheld exception:** on phones/tablets the meter never opens its own stream — on Android Chrome the page's `getUserMedia` stream and the system speech service compete for the single microphone, and the loser gets silence rather than an error (recognition then never fires `onresult`). The waveform is decoration; recognition is the answer, so the recognizer gets the mic exclusively there.
- **Button states** (`DictationButton`): listening = pulsing red mic (never a crossed-out icon — a slash reads as "disabled" while the bar says "Listening"); failed = default icon, warning tint, specific tooltip, plus a composer toast; unsupported or mic-blocked = disabled, crossed-out mic with the tooltip "Voice input not supported or blocked."
- **Language**: explicit setting (Auto / en-US / en-GB / en-IN / hi-IN / es / fr / de / pt / ja / ko / zh / ru) with navigator-language fallback.
- **Settings** live in the Voice section (`DictationSettingsCard`): recognition language, spoken commands, filler removal, smart punctuation, confidence alerts, and the custom vocabulary (max 50 terms). Stored on-device under `kavora.dictation.settings.v1`.

## Transport: Silero VAD (`@ricky0123/vad-web`) + Groq Whisper LPU (`whisper-large-v3-turbo`)

Kavora's primary voice input pipeline uses client-side Voice Activity Detection (`@ricky0123/vad-web`, self-hosted ONNX/WASM under `public/vad/`) paired with Groq's LPU-accelerated `whisper-large-v3-turbo` model multiplexed onto `POST /api/tools` (`action: 'voice.transcribe'`):

1. **Hands-free end-of-speech detection**: `MicVAD` monitors microphone frames locally in WebAssembly (`'wasm-unsafe-eval'`). When the speaker pauses (`onSpeechEnd`), recording stops automatically without requiring a manual **Stop** click.
2. **Optimistic UI & instant auto-send**: Immediately upon `onSpeechEnd`, `DictationBar` transitions to an optimistic `Transcribing with Whisper — sending automatically…` state (`data-transcribing="true"`), encodes the 16 kHz mono PCM samples to 16-bit WAV, uploads to `POST /api/tools`, shapes the transcript through Kavora's faithful-transcript pipeline, populates the composer draft, and automatically fires the chat request.
3. **Graceful browser fallback**: When WebAudio/VAD or server `GROQ_API_KEY` is unavailable, `useDictation` transparently falls back to the browser's `SpeechRecognition` engine described above. Raw audio is never stored or logged on Kavora servers, and `GROQ_API_KEY` remains strictly server-only.

## Files

| File                                                     | Role                                                                         |
| -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `src/features/voice/dictation/dictation-text.ts`         | Pure text pipeline: commands, fillers, dictionary, capitalization            |
| `src/features/voice/dictation/dictation-engine.ts`       | Recognition mechanics: restart loop, watchdog, confidence, errors            |
| `src/features/voice/dictation/dictation-settings.ts`     | Preferences store, language resolution, persistence                          |
| `src/features/voice/dictation/use-dictation.ts`          | React hook: session state, commit pipeline, level meter                      |
| `src/features/voice/dictation/DictationSettingsCard.tsx` | Settings UI                                                                  |
| `src/components/chat/DictationBar.tsx`                   | Live caption + waveform + stop UI                                            |
| `src/components/chat/DictationButton.tsx`                | Controlled toggle button                                                     |
| `tests/voice-dictation-text.test.ts`                     | Pipeline evaluation (39 cases with the engine suite)                         |
| `tests/voice-dictation-engine.test.ts`                   | Mechanics evaluation with a scripted fake recognizer                         |
| `tests/voice-dictation-ui.test.tsx`                      | jsdom UI + full composer flow evaluation                                     |
| `scripts/voice-ux-audit.mjs`                             | Playwright visual audit (`npm run ux:voice-audit`; needs a browser download) |
