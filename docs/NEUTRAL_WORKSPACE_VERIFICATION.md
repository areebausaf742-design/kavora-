# Neutral workspace verification

## Scope

Typography, welcome composition, navigation branding, and a shared neutral composer in both themes. No provider, authentication, database, deployment, or API changes.

## Checks actually performed

- Retrieved the edited source files from GitHub and compared them with the branch base before committing.
- Counted opening and closing braces in the five edited CSS files after stripping comments; counts matched. This is a basic structure check, not a CSS parser or build.
- Calculated WCAG contrast from the composer theme tokens:

| Theme | Text on composer | Muted text on composer | Focus border on composer |
| --- | --- | --- | --- |
| Dark | 13.63:1 | 6.61:1 | 4.54:1 |
| Light | 17.93:1 | 7.34:1 | 4.48:1 |

These calculations cover token pairs, not a rendered-screen accessibility audit.

## Added or updated regression coverage — not executed here

- `tests/welcome-stage-refinement.test.ts`: theme token contrast, neutral focus boundaries, compact controls, safe keyboard/short-viewport rules, and the focused welcome composition.
- `tests/animated-composer-placeholder.test.tsx`: static composer hint across focus, draft, private and streaming states; preserves coverage of the optional animated leaf.
- `tests/neutral-workspace-send.test.tsx`: draft retention on rejected send, clearing on accepted send, streaming submission guard, Stop control, and unavailable-model keyboard guard.
- Existing IME, Shift+Enter, attachment, model-selection and streaming-history tests remain in the suite.

## Not run / release gates

There was no runnable checkout or browser in the editing environment. No claims are made that typecheck, ESLint, Vitest, a production build, or browser tests passed. No screenshots were generated. The pull request is deliberately a draft until these checks are completed on its actual head.

Run `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` on Node 24. Run the existing relevant browser checks as described in `docs/TESTING.md`.

Inspect light and dark themes at 360, 390, 768, 1024, and 1440 CSS pixels, plus a short landscape viewport. Verify:

1. Full greeting and composer fit; no horizontal document scroll.
2. Expanding/collapsing the sidebar keeps the composer aligned with messages.
3. Opening the software keyboard retains access to Send and the model picker.
4. Long drafts grow and scroll within the composer; file attachments and active-mode chips remain reachable.
5. Send, rejected send, IME Enter, Shift+Enter, mobile newlines, Stop, and streamed responses preserve the draft/focus behavior.
6. Tools hidden from the compact rail remain available in the + menu.
7. Keyboard focus is visible; reduced-motion mode introduces no decorative animation.
8. The optional voice-enabled configuration still fits its controls without clipping.

Capture phone and desktop screenshots in both themes before marking ready for review. Check the actual PR head's CI and conflict status before merging.
