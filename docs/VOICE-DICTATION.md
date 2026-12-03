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
- **`resultIndex` iteration.** `event.results` is cumulative; results are read from `event.resultIndex` so finalized text never duplicates.
- **Watchdog.** If events stop entirely (a documented silent failure mode), the engine force-restarts a bounded number of times, then errors.
- **Confidence tracking.** Per-segment confidence is collected for the session; below the 0.55 floor with alerts on, the live bar shows a "Check wording" hint.
- **Error mapping.** `not-allowed` → permission, `audio-capture` → microphone, `network` → network; `no-speech`/`aborted` are recoverable and never end the session.

## User experience

- **Live caption bar** (`DictationBar`): waveform driven by a real microphone level meter (`getUserMedia` + `AnalyserNode`, best-effort — recognition continues if the meter fails), the interim caption (`dir="auto"` for mixed-language sessions), a low-confidence hint, and one stop control. Pattern reference: ChatGPT Live Dictation (waveform + text) and Claude Code's inline voice bar.
- **Push-to-talk style hotkey**: `Mod+Shift+M` (⌘⇧M / Ctrl+Shift+M) toggles dictation from anywhere, including inside the message field. Registered in `SHORTCUT_REGISTRY`, so it appears in the shortcuts dialog.
- **Language**: explicit setting (Auto / en-US / en-GB / en-IN / hi-IN / es / fr / de / pt / ja / ko / zh / ru) with navigator-language fallback.
- **Settings** live in the Voice section (`DictationSettingsCard`): recognition language, spoken commands, filler removal, smart punctuation, confidence alerts, and the custom vocabulary (max 50 terms). Stored on-device under `kavora.dictation.settings.v1`.

## Privacy and transport

Dictation uses the browser's built-in recognition (Chrome/Edge stream to their vendor service; Safari can run on-device). Kavora adds no server transcription lane: audio never reaches Kavora servers, and only the resulting text enters the chat pipeline. The level meter reads microphone amplitude locally and discards it.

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
