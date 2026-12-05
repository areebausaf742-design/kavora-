# Kavora Design Rules

Read this before changing any style, token or shell component. It applies to
people and to AI coding agents (Copilot, v0, Arena, Aider, Claude, Cursor).

## Sources of truth

| What | Where |
|---|---|
| Colours, type, spacing, radii, motion, shadows | `src/styles/tokens.css` |
| Model lineup shown to users | `src/config/models.ts` |
| Shell layout (sidebar, top bar, dialogs) | `src/styles/shell.css` |
| Composer | `src/styles/composer.css` |
| Messages and answers | `src/styles/chat.css` |
| Token and contrast tests | `tests/design-tokens.test.ts`, `tests/shell-design-system.test.tsx` |

`src/lib/mock-threads.ts` holds demo fixtures only. Never put product
configuration there.

## Rules

1. **Edit, don't layer.** Change the rule where it lives. Do not add a new
   stylesheet that overrides an existing one. `premium.css` is legacy and must
   shrink, never grow.
2. **Tokens only.** No raw hex colours or pixel values in `src/components`. Add
   a token to `tokens.css` first, defined for both themes.
3. **Every token in both themes.** If you add or change a token in one theme
   block, define it in the other in the same commit. A missing light value
   silently falls back to the dark one.
4. **One theme mechanism.** Do not introduce a third way of switching themes.
   Use the existing `.light` / theme provider path.
5. **Import CSS from `globals.css`.** Importing a stylesheet from a component
   makes its position depend on chunk load order (see commit da3c01b).
6. **One redesign branch at a time.** Do not open a second UI redesign PR
   while one is open. Rebase on `main` before resolving conflicts in
   `tokens.css`, `shell.css` or `composer.css`, and never resolve them by
   editing tests until they pass.
7. **Test behaviour, not class names.** New UI tests should query by role and
   accessible name. Avoid asserting exact Tailwind class strings.
8. **Keep files small.** Do not add to files over 40 KB
   (`use-workspace.ts`, `ComposerDock.tsx`, `engine.ts`, `repository.ts`).
   Extract a new module instead.
9. **No emoji or banned icons** (`Sparkles`, `Zap`, `Bot`) in shell sources.
   This is enforced by `tests/shell-design-system.test.tsx`.
10. **Honest copy.** Do not describe a feature in the UI, README or legal pages
    unless it exists in the code today.

## Known debt (do not make worse)

- `tokens.css` is dark-first (`:root` is dark, `.light` overrides), while the
  product ships light-first. Flipping it is planned as a separate PR.
- Settings sections exist in both `src/components/settings/` and
  `src/features/settings/sections/`. Pick one before adding a new section.
- Both `radix-ui` and `@base-ui/react` are installed. Use the one the
  surrounding component already uses.
