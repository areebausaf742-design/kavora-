# Kavora interface audit

Audit date: 2 December 2026
Build audited: `arena/0ee8e61f-kavora` from `b1d797c` (Next.js 16.4.6, Turbopack dev server)
Reviewer method: live render, not code reading alone — Playwright (Chromium 159 headless) at 1440×900 @2×, 1280, 1024, 768 and 390×844 (touch), plus axe-core 4.x (WCAG 2.A/AA, 2.1 A/AA) and computed-token probing.

---

## How this was reviewed

| Area | What was actually done |
| --- | --- |
| Capture | 20 full-resolution states: home, first-run, thread (markdown, code, table), streaming mid-flight, scrolled-up thread, hover, focus, light theme, command palette, sidebar drawer, settings (desktop, light, 200 % zoom), Settings root, Appearance, Memory, Artifacts, Provider Hub, composer with Search / Deep Research / Think toggled |
| Interaction | Real key presses (Tab, Esc, Ctrl/Cmd-K), real taps on a touch context, real hover, mode toggles, streaming stop state, 2× CPU-free render (no throttling needed for static states) |
| Accessibility | axe-core on `/`, `/settings`, `/memory`, `/artifacts`, `/providers` in dark and light; computed contrast for every text/border/background pair in both themes; tab-order walk of the drawer; focus-ring inspection |
| Responsive | Reflow at 1024, 768, 640 (≈200 % zoom) and 390; hit-target census of every visible interactive element on mobile |
| Tokens | Computed styles pulled from the live DOM (`--text`, `--text-muted`, `--text-faint`, `--border`, `--surface`, radii, shadows, type scale) and compared against `src/styles/tokens.css`, `shell.css`, `chat.css`, `settings.css` |

Two limits, stated up front:

1. **The live model lane is not configured in this environment**, so assistant responses were driven through a deterministic SSE stream (`{type:"delta"}`, `{type:"reasoning"}`, `{type:"meta"}`) to test real rendering. That isolates the *interface* correctly but means latency and provider-error presentation were reviewed from code plus the real "live model is temporarily unavailable" state, not from live traffic.
2. **Figma was reachable but had nothing to read.** The credential validates, yet the connection's default team resolves to the profile name ("Areeb Ausaf") rather than a numeric team id, and no Kavora file key was supplied, so the file tree could not be opened. Give me a `figma.com/design/<fileKey>` URL (or a numeric team id) and I will audit frames node-by-node and leave pinned comments. Until then this report is a render audit, which is the stronger source for UI defects anyway.

Evidence images are in `docs/audit/evidence/` and are referenced by number below.

---

## 1. Verdict

The product already reads as **expensive**. Warm near-black, one ink accent, Newsreader only at the entrance, hairline geometry, a composer with a real elevation story, and zero emoji or gradient-card clutter. That is a deliberate, senior choice and it is the reason most AI apps look cheaper next to it.

The gap to flagship is not taste. It is **systemic consistency and evidence of care in the AI surface**:

- The app is visually operated by **two design systems** (the `kv-*` CSS shell and Tailwind/shadcn feature pages) with two focus idioms, two title scales, and 131 arbitrary `var()` utility values.
- The **answer itself is under-designed**: tables leak as raw pipe characters, code has no language label or highlighting, and no message says which model, tier, latency, or evidence produced it — while the engine already streams `meta` usage and reasoning steps.
- Detail defects read as "demo": 40 px icon rail, keyboard tooltips on touch, 36 px drawer rows, no focus trap in the drawer or palette, an accessible-name mismatch on nearly every list control, and text clipped beneath the floating thread header.

Fix the answer surface and the system fractures, keep the visual language, and this becomes a product a design org would put its name on. The rest of this document is the working list.

### Five moves, in order

1. **Make the answer first-class** — GFM tables, code anatomy, provenance strip, jump-to-latest, provenance-aware errors.
2. **One primitive layer** — one focus recipe, one type scale, tokens only (delete arbitrary `var()` utilities).
3. **One shell chrome** — the sidebar/header should not disappear when you leave chat; settings should not be a third navigation model.
4. **Touch and keyboard parity** — 44 px minimum on mobile, trap focus in overlays, hide `⌘` hints on coarse pointers.
5. **Microcopy table** — one name per object and per capability, enforced in a lint-able doc.

---

## 2. What is already flagship-grade — protect it

These are not "nice"; they are the strategic assets of the look. Do not redesign them while fixing the rest.

1. **Editorial entrance.** Newsreader at 40/48 for "Where should we begin?" against Inter 14 interface text. The serif is used once, where it is read as a sentence, and never in a control. Measured: `--font-greeting` → 40 px / 48 px, `--font-ui` → Inter Variable. (Evidence 01)
2. **A single ink accent.** `--accent: #f2f1ec` on `#0e0e0d`, `--accent-contrast` inverted. No brand blue, no gradient. This is the single biggest reason the UI does not look "AI-generated cheap".
3. **Editorial reading column.** Assistant prose is 16/28 at max 720 px with first/last margin collapse (`chat.css:268`). Body text contrast 17.08:1, lists and inline code inherit the same measure. (Evidence 02)
4. **A real elevation ladder.** Controls 8 px, menus 12 px, sheets 16 px, composer 20 px, pills 999 px. The composer adds an inset 1 px top highlight plus a deep, soft shadow — measured `rgba(255,255,255,0.024) inset 0 1px 0 • rgba(0,0,0,0.16) 0 10px 28px`. That is the correct way to sit a large surface on near-black.
5. **A deliberately split type scale.** 12 caption / 13 control / 14 UI / 16 prose / 20 title / 24 page title. Exposed as `.kv-caption`, `.kv-control`, `.kv-ui` in `shell.css` and mapped to Tailwind in `globals.css`.
6. **Focus is designed.** `--focus-ring: 0 0 0 2px var(--bg), 0 0 0 4px var(--accent)` creates a halo that works on both themes (verified on the sidebar search button: `rgb(14,14,13) 0 0 0 2px, rgb(242,241,236) 0 0 0 4px`).
7. **Light mode is a designed twin**, not an inversion: warm ivory `#f6f6f3` / surface `#efefea` / ink `#111110`, and capability hues re-tuned darker (`--kv-web #0b7a6c`, `--kv-think #8f5f0a`). (Evidence 03)
8. **The command palette** groups by action class, shows chord glyphs as small keycaps, and scopes to "threads and actions" — a professional affordance, not a gimmick. (Evidence 06)
9. **Honest state copy.** "Server sync is off — memories are saved in this browser only." "Configured but not active." Typed web-search errors. This is the opposite of demo-hype.
10. **Content-first empty state.** No feature-card grid, no fake testimonials, no mascot. Just a question and a composer.

---

## 3. The design system has fractured into two

### 3.1 Evidence of two systems living side by side

| Signal | Chat shell | Settings / hubs |
| --- | --- | --- |
| Focus | `box-shadow` ring (`shell.css:50`) | `outline: 2px solid` (`settings.css:39`) |
| Page title | 20 px (`--chat-title-size`) | 24 px (`settings.css:84`) |
| Row height | 36 px thread rows (`--kv-row-height`) | 56 px settings rows (`settings.css:126`) |
| Nav model | Sidebar + thread header | Duplicated top nav ("Workspace · Providers · Memory · Artifacts · Settings") | none (back button) |
| Styling source | `kv-*` classes in 3,300 lines of CSS | Tailwind utilities + shadcn primitives |

It reads as *two products that agree on colour*. At a glance each screen looks good; side by side the seams show.

### 3.2 Three concrete consequences

1. **Focus looks different depending on the page.** A keyboard user crossing from Chat to Settings sees the focus halo change shape. Pick one: keyboard-only `outline` with `outline-offset: 2px` is the most robust (it survives `overflow: hidden` and transforms). Delete the other.
2. **Headings compete.** Settings' 24 px centred title plus 13 px grey group labels plus 17 px row labels is a three-voice hierarchy in a 700 px page. Chat uses 20 px/600 titles. Flagship settings pattern: left-aligned 20 px title, 13 px description under it, 44–48 px rows at 15 px, one quiet group label.
3. **Tailwind is carrying tokens by hand.** 131 occurrences of `-[var(--…)]` in TSX, plus 34 raw hex values in `tokens.css` and 15 in the other stylesheets. Every one is a place a future change will miss.

### 3.3 Radius and motion vocabularies

- Five radii appear in one thread screenshot (8 controls, 12 menus/cards, 16 surfaces, 20 composer, 999 pills). Collapse to **8 / 16 / 999**, and declare the composer's 20 px an intentional exception in a comment.
- Durations: 120 focus, 140 menu, 150 default, 160/180 search panels, 220 chat, 1.6 s skeleton. Collapse to **120 / 180 / 240** plus a skeleton duration; two easings (`--ease-standard` and one exit easing). Today five durations arrive by feel.

---

## 4. The AI answer surface — where the flagship bar is actually missed

This is the most important section. Users judge an AI product by the answer, the failure, and the wait — not by the sidebar.

### 4.1 Markdown tables are broken (P0, visible to any user)

`react-markdown` is mounted **without `remark-gfm`** (confirmed: not in `package.json`, no `remarkPlugins` in `src/components/chat/MemoizedMarkdown.tsx`). A table in the model output renders as:

```
| Step | Owner | Budget | --- | --- | --- | | Indexing | Platform | 2 days | | Rerank | ML | 3 days |
```

(Evidence 02 and the streaming capture.) For a workspace that markets "architecture specs" and "SQL/schema" artifacts, this is the single most damaging visual defect: it is exactly the moment the user is evaluating competence. Either add `remark-gfm` (tables, strikethrough, task lists, autolinks) and style them with the token table rules already present at `chat.css:408`, or remove table guidance from the answer contract. Do not ship both.

### 4.2 Code blocks have no anatomy

`CopyablePre` is a bare `<pre>` with a sticky copy button; there is no language label, no filename, no syntax colour (no Shiki, Prism, or highlight dependency is installed), no wrap toggle, and long lines scroll horizontally with no affordance. Flagship convention:

- header strip: language (from the fence info string) on the left, copy + wrap on the right;
- Shiki (or `rehype-highlight`) tokens mapped to four semantic colours, not a rainbow theme;
- max-height with a "show all" control for long files;
- the copy control stays in the header, never floating over the first line.

### 4.3 No provenance on an answer

Provider Hub promises "map models to Kavora tiers, and choose your active brain". The thread never tells you which tier answered, which provider served it, how long it took, how many tokens it used, or whether web evidence was attached — even though the stream sends `meta.usage`, and the engine emits `reasoning` steps and `search` status frames.

Add a **provenance line** under the actions row:

`Kavora Pro · 2.4 s · 1.2k tokens · 4 sources` — with the reasoning disclosure it already has ("Show reasoning").

This one element does more for "professional AI workspace" positioning than any visual restyle, because it is the thing user-facing AI products (Claude, ChatGPT, Perplexity) all converged on, and it makes the tier system legible.

### 4.4 Streaming and long-answer behaviour

Verified live: text streams, the send button becomes a stop square (good), and `Show reasoning` collapses the trace. Missing:

- **The conversation clips under the floating thread title.** At the top of a long answer, a user bubble is cut behind the centred header (evidence: streaming capture). The scroll container masks only 24 px; the header is 48 px and transparent. Tie the mask to the header height, and add a 1 px hairline or a subtle backdrop blur once content is behind it.
- **No "jump to latest" control.** Once the user scrolls up mid-stream, there is no affordance to return, and the stream continues below.
- **No first-token skeleton.** The gap before the first delta is a blank column. A single quiet line ("Thinking…") that becomes the reasoning disclosure would make the wait legible.
- **Reasoning steps are a single toggle**, not a timeline. The engine emits discrete steps; showing them as a 3–5 line muted list (with elapsed time) is both honest and calming.
- **Mid-stream failure** has no partial-content treatment: a stopped stream should keep the text, mark it "Stopped", and offer continue/retry, not replace it with an error banner.

### 4.5 Failure states are one line short

The real failure renders as a calm red-tinted strip: "The live model is temporarily unavailable. Try again shortly." with a "Try again" button. Tone is right. What is missing:

- the *cause class* the engine already knows (rate limit / credentials / unavailable);
- a **"switch provider"** action — you have a Provider Hub with five providers and the UI doesn't route around a failing one;
- a "copy diagnostic" affordance for support;
- an explicit statement that nothing was charged / no partial answer exists.

### 4.6 The message action row

Three 32 px icon-only controls (copy, retry/regenerate, branch) appear on hover and are hidden during streaming. On touch they are forced visible (`@media (hover:none)` — correct), but on desktop they are undiscoverable and there is no label, no tooltip delay, and no keyboard ordering guarantee. Flagship pattern: keep the row quiet at rest, but add a tooltip on focus and a first-class **Regenerate** label on the latest answer (the action users reach for most), and give destructive/steering actions a confirmation of *result*, not of intent.

---

## 5. Composer

The composer is the most-designed object in the product, and it is three fixes from excellent.

1. **Modes are indistinguishable.** With Search on, Deep Research on, or Think on, the active pill is the same neutral fill (evidence 05). `--kv-web`, `--kv-think`, `--kv-deep` exist and pass contrast in both themes (dark 8.11 / 9.36 / 8.00; light 4.83 / 5.09) but are never used here. Use one **1 px underline or a 3 px dot** in the capability hue plus a text-colour step — restraint, not a coloured pill.
2. **One control, two names.** The button's visible text is "Search"; its `aria-label` is "Web Search". This is also the source of a WCAG 2.5.3 failure (see §8) and of the mismatch with "Thinking and search" in Settings. Choose "Web search" everywhere, and shorten "Deep Research" to "Deep research" in sentence case to match "Think".
3. **The disabled send button vanishes.** `disabled` leaves a grey square on a grey field (border 1.28:1). Keep the arrow visible at reduced opacity so the primary action never disappears from the layout.
4. **Width.** The composer is 672 px while prose is 720 px. The left edges nearly align; the right edges do not, so the "spine" of the page looks slightly bent on wide screens (evidence 02). Either match the measure exactly or centre both on the same 720 track.
5. **The attach control** is a 40 px paperclip with a tooltip; there is no drag-drop affordance, no file chip preview, and no stated limit. If context files are a headline feature (Provider Hub and Memory imply they are), the composer should say so on first drop.
6. **The plus button** opens a menu (verified in DOM: `aria-label="More options"`), duplicating attach. Remove one.

---

## 6. Navigation and wayfinding

1. **Three navigation models.** Chat = persistent sidebar + thread header. Hubs (Providers, Memory, Artifacts) = their own top nav. Settings = no nav, just a back chevron. A user who learns the app in chat loses the map in Settings. Choose the persistent sidebar as the contract; hubs become routes *inside* it, and Settings becomes a route with a section list, not a page that replaces the chrome.
2. **The sidebar's information design is thin.** One "Today" group, 36 px rows, no pin, rename, or archive in place, and "New chat" / "Search chats" occupy the two most valuable pixels. Flagship sidebars add: date grouping (Today / Yesterday / Previous 7 days), an inline search field on focus, a "Pinned" group, and a footer that carries account + plan + settings as one control (currently two 32 px icons plus a floating "N" devtools badge).
3. **Workspace switcher with no second workspace.** "Kavora ▾" appears everywhere and opens a menu; if it does nothing beyond duplicating Settings, remove it or make it the account + workspace switcher proper.
4. **Mobile drawer.** Two full-viewport overlay layers are in the DOM (a `fixed inset-0 z-40` scrim and a `kv-overlay z-60`), the drawer covers ~66 % of the viewport, there is no visible close affordance other than the 40 px toggle, the background is **not** inert (`main[inert]` absent, `aria-hidden` absent), and a desktop keyboard tooltip — "Toggle sidebar · ⌘B" — is rendered on a touch device (evidence 04). Required: one scrim, `aria-modal`, focus trap, Esc, swipe-to-close, and `@media (hover: none) { kbd { display: none } }`.

---

## 7. Settings and the admin surfaces

The Settings root is calm and legible; it is also the least "flagshipped" screen.

- **Header pattern**: back chevron floating at the left, title centred, no description. Compare Linear/Stripe: left-aligned title, one-line description, search under it, groups of 8 px-radius cards. Centred titles with a floating back circle are a mobile pattern being used at 1440 px.
- **Search settings** is a full-width field with only a magnifier: no shortcut hint, no grouping of results by section, no empty-state suggestions. Bind it to `⌘/` and show "Section · Row" trails.
- **Appearance is under-specified** for a product with a designed light theme: Theme and Text size only. Add density, motion (already respecting `prefers-reduced-motion` — surface it), and code-block theme, all of which you already implement in CSS.
- **Zoom**: at 640 px (≈200 %) the layout holds, but the fixed devtools bubble overlaps content — dev-only, yet it demonstrates there is no reserved safe gutter for a bottom-left fixed control.
- **Provider Hub** is honest and well-structured ("Configured but not active"), but the page makes you read five identical forms to understand one decision. A flagship version leads with the *decision* ("Active brain: Kavora → Anthropic · claude-sonnet"), then reveals per-provider detail. (Evidence 08)
- **Memory** has the strongest information design of the hub pages — context budget, chunk inspector, retrieval budget — but uses "vault", "entries", "pinned", "tokens", "chunks" within one screen, and the right column repeats a card inside a card. (Evidence 07)
- **Artifacts** is close to excellent (list + code + version diff + specification tabs) but the code pane has the same missing anatomy as chat code blocks, and the "New revision" button is the strongest element on the page while version history is a tab. (Evidence 09)

---

## 8. Accessibility — measured, not assumed

### 8.1 axe-core, dark and light

Every page returned exactly one serious rule: **`label-content-name-mismatch`** (WCAG 2.5.3), 3 nodes on `/`, 4 on `/settings`, 9 on `/memory`, 6 on `/artifacts`, 3 on the thread view.

Examples from the DOM:

```
<button aria-label="New thread">New chat</button>
<button aria-label="Memory: Design Token & Zero-Raw-Pixel Law" aria-pressed="true">
<a aria-label="Artifact: Execution Ledger Service" aria-pressed="true">
```

The visible text is not contained in the accessible name, so voice-control users cannot say what they see. Fix rule: if the element already has visible text, **delete the `aria-label`**; if the name must be longer, start it with the visible string exactly.

### 8.2 Contrast (computed)

| Pair | Ratio | Verdict |
| --- | --- | --- |
| text / bg (dark) | 17.08 | excellent |
| muted / bg (dark) | 7.46 | excellent |
| faint / bg (dark) | 5.50 | pass |
| muted / surface (dark) | 7.12 | excellent |
| faint / surface (dark) | 5.25 | pass |
| text / bg (light) | 17.45 | excellent |
| muted / bg (light) | 6.01 | pass |
| faint / bg (light) | 4.80 | pass, near threshold |
| faint / surface (light) | 4.50 | borderline — raise `--text-faint` to `#6a655c` |
| border / surface (dark) | 1.22 | low — see below |
| border / surface (light) | 1.17 | low |
| user bubble / bg (dark) | 1.12 | separates by area, not contrast |
| composer border / bg (dark) | 1.28 | low |

Text is genuinely healthy. The risk is **component boundaries**: a 1.2:1 border is the only thing separating menus, cards, and the composer from the page, and on a dim laptop or OLED phone that plane disappears. WCAG 1.4.11 requires 3:1 where a boundary conveys state. Two acceptable fixes without going loud:

- raise the *surface* step (e.g. `--elevated #1f1d1a` against `--surface #191817`) and keep hairline borders decorative;
- give interactive boundaries a real value, e.g. `--border-strong #3a3733` on inputs/menus (1.50:1 — still quiet, but paired with a background change it is unambiguous).

### 8.3 Touch targets (mobile, measured)

| Surface | Visible interactive elements | Under 44×44 |
| --- | --- | --- |
| Home | 9 | 9 — composer rail 40×40, model switcher 87×32, textarea 40 tall |
| Drawer | 24 | 24 — rows 283×36 and 283×40, thread option 40×40 |
| Settings | 15 | 1 — search field 42 tall |

The mobile app is currently *entirely* below the 44 px guideline except Settings. Raise the composer rail to 44, thread rows to 48 in the drawer, and model switcher to 44 tall.

### 8.4 Keyboard and dialogs

- Focus ring: verified visible and consistent on the shell; Settings uses a different idiom (§3.1).
- **Drawer**: tab order walks the drawer, then continues into the obscured page (no trap, no `aria-modal`, no `inert` on the canvas).
- **Command palette**: `role="dialog"` with `aria-labelledby` is present (good) but no `aria-modal="true"`; verify focus return to the invoking control on close.
- **Reduced motion**: honoured — a scan under `prefers-reduced-motion: reduce` found zero animations above 50 ms.

---

## 9. Content design — the part that reads "professional"

- **Object naming drifts**: chat / thread / conversation are all used for the same object ("New chat" in the sidebar, "New thread" in a11y labels and the palette, "No conversations yet" in the empty sidebar). Memory calls itself a "vault" with "entries" that are "pinned"; Artifacts calls a version a "revision" in one place and a "version" in another.
- **Capability naming drifts**: "Search" (composer), "Web Search" (`aria-label`, settings copy), "Thinking and search", "Deep Research" vs "research", "Think" vs "reasoning trace".
- **The empty state teaches nothing about capability.** The one line under the greeting is excellent and specific ("Ask, research, and create—without losing your place."). Add, under the composer, one muted line that names the three modes in plain language, or a single "What can it do?" disclosure. Flagship products teach the mode where the mode lives.
- **Error copy** is calm and honest — keep the tone — but add the next step and the consequence (§4.5).
- **No emoji anywhere, no hype words.** Protect this in the design review checklist.

A microcopy table (object, canonical noun, allowed synonyms, surface) in `docs/` and enforced in PR review will hold this line better than more CSS.

---

## 10. Flagship AI surface — the UX spec to build toward

Ordered by user impact. Items 1–4 are the difference between "well-styled chatbot" and "professional AI workspace".

1. **Provenance strip per answer** — model tier, provider, elapsed time, tokens, evidence count, expandable into the reasoning steps you already stream.
2. **Answer anatomy** — GFM tables, code header (language / copy / wrap), footnote citation chips (already present), an explicit "not enough evidence" state fed by `evidence.ts`, and inline artifact cards with preview (Workbench exists but is not surfaced from the answer).
3. **Regeneration as versions, not replacement** — v1/v2 tabs on the answer, "retry with another provider", diff on prompt edits.
4. **Transparency while long jobs run** — Deep Research as an inline plan checklist (per-step status, elapsed time) in the answer column, with a convergence summary at the end; not a separate panel that steals the reading column.
5. **Memory transparency** — a quiet "used 2 memories" chip on answers that consumed workspace memory, expanding to the entry titles; "saved to memory" is already implied, make it visible.
6. **Power surface without clutter** — `/commands`, `@context` mentions, and selection-to-quote, all rendered in the same typographic menu language as the palette (no icon grids).
7. **Steering and undo** — edit a prior user turn and re-run from that point; branch from a message; undo toasts (with a countdown) on destructive actions instead of confirm dialogs for reversible ones.
8. **Read-aloud and copy-with-formatting** — you already ship a voice lane; surface it on the answer, not only in the composer.

---

## 11. Do not do — protect the position

- No emoji as iconography, no mascots, no confetti on completion.
- No coloured card grids or "feature cards" on the home screen; the composer is the product.
- No second accent for "AI" branding. One ink accent; capability hues only as marks, labels, and 1 px rules.
- No `border-radius: 24px+` surfaces; keep 8 / 16 / 999 and the composer's intentional 20.
- No glassmorphism beyond one defined use (modal sheet backdrop) — the current near-black already has depth.
- Do not let Settings and Chat keep different type scales or focus idioms "for now". That is the fracture.

---

## 12. Prioritised backlog

**P0 — this week (visible defects, all small)**

1. Add `remark-gfm`; style tables with the existing token rules; add a table overflow wrapper (already present) and a striped/hover row state.
2. Fix `label-content-name-mismatch` across the app by removing redundant `aria-label`s.
3. Mobile hit targets ≥ 44 px on the composer rail, model switcher, and drawer rows.
4. Drawer/palette: `aria-modal`, focus trap, Esc, return focus; one scrim only.
5. Hide `kbd` hints behind `@media (hover: hover)`.
6. Composer: single capability hue for the active mode, one name per control, visible disabled send arrow.
7. Tie the scroll mask/fade to header height so answers never clip behind the title.

**P1 — next two weeks**

8. One primitive layer: one focus recipe, one title scale, tokens only (remove the 131 arbitrary `var()` utilities; add lint rules).
9. Provenance strip + reasoning timeline + jump-to-latest + first-token line.
10. Code block anatomy (language, copy, wrap, highlight).
11. Settings re-shell: left-aligned header, description, section list, 44–48 px rows.
12. Sidebar: date groups, inline search, pin/rename/archive, footer account control.
13. Error card with cause class, switch-provider, copy diagnostic.

**P2 — design-quality pass**

14. Border/surface contrast step; `--text-faint` light boost to ≥ 4.6.
15. Motion and duration scale consolidation; exit easing.
16. Light-mode parity sweep (bubbles, hover, menus) with screenshots at both themes for every state.
17. Artifacts code pane and Memory card-in-card cleanup; Provider Hub decision-first layout.
18. Figma: mirror the token table and the 20 states as a documented library, then audit against this file.

---

## Appendix A — token and measurement reference

Current dark theme (`src/styles/tokens.css`):

```
--bg #0e0e0d   --surface #141413   --elevated #1b1b1a
--border #262625   --hairline #1f1f1e
--text #f2f1ec   --text-muted #a3a199   --text-faint #8a8982
--accent #f2f1ec   --accent-contrast #0e0e0d
--kv-web #56b8a8   --kv-think #d9ae62   --kv-deep #6ea8fe
```

Current light theme:

```
--bg #f6f6f3   --surface #efefea   --elevated #ffffff
--border #deded8   --text #111110   --text-muted #5f5e58   --text-faint #6e6d66
--kv-web #0b7a6c   --kv-think #8f5f0a   --kv-deep #1f5fbf
```

Measured in-page type (computed):

| Element | Size / line | Family |
| --- | --- | --- |
| Greeting | 40 / 48 | Newsreader Variable |
| Assistant prose | 16 / 28 | Inter Variable |
| Sidebar row | 14 / 20 | Inter Variable |
| Composer toolbar | 13 | Inter Variable |
| Code | 13 | JetBrains Mono Variable |
| Settings title | 24 / 32 | Inter Variable |
| Settings row | 17 | Inter Variable |

Shadow and elevation:

```
composer: inset 0 1px 0 rgba(255,255,255,.024), 0 10px 28px rgba(0,0,0,.16)
menu:     0 8px 24px -4px rgba(0,0,0,.5)
```

## Appendix B — evidence index (`docs/audit/evidence/`)

| File | What it proves |
| --- | --- |
| 01-home-dark.png | Entrance typography, composer elevation, empty-state restraint |
| 02-thread-dark.png | Reading column, code block without anatomy, raw pipe table leak |
| 03-settings-light.png | Light-theme twin, settings header pattern, row system |
| 04-mobile-drawer.png | 66 % drawer, desktop `⌘B` tooltip on touch |
| 05-composer-modes.png | Search / Deep Research / Think all share one neutral active fill |
| 06-command-palette.png | Palette grouping and keycap chords |
| 07-memory.png | Strongest hub page; vocabulary drift; card-in-card |
| 08-providers.png | Decision buried under five identical forms |
| 09-artifacts.png | Best hub layout; code pane parity gap |
| 10-token-experiment-warm-ivory.png | Token experiment (warm ivory variant) for comparison |
| 11-settings-200pct-zoom.png | Reflow at 200 %; fixed-control overlap |
| 12-home-1024.png | Mid-width header/composer alignment |

## Appendix C — how to reproduce

```bash
npm ci
npm run dev -- --hostname 0.0.0.0 --port 3000
```

Playwright rig used for the captures: Chromium headless at `deviceScaleFactor: 2`, `colorScheme: dark` and `light`, viewports 1440×900 / 1280×800 / 1024×768 / 768×900 / 390×844 (`isMobile`, `hasTouch`), axe-core injected via `addScriptTag` and run with

```js
axe.run(document, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa'] })
```

Streaming states were produced by intercepting `**/api/chat` and fulfilling an SSE body with `{type:"reasoning"}`, `{type:"delta"}`, `{type:"meta"}` and `{type:"done"}` frames — the same event contract the engine emits (`src/lib/ai/types.ts:38`).

## Appendix D — Figma follow-up

To complete the Figma half of this review, send one of:

- a file URL: `https://www.figma.com/design/<fileKey>/<name>` (node id optional), or
- a numeric team id from `figma.com/files/team/<id>/…`.

I will then: list the file's frames and components, export key frames at 2× for a side-by-side with the evidence set, check every frame against the token table above (colour, radii, spacing, type), and leave pinned comments per frame instead of one long document.
