# Kavora UI polish, honest shortcuts, add-first Memory — design

## Intent

The workspace looks like a competent template. The Memory page buries its one job (saving a note) under a navigation strip, a split inspector, and a stray "Search" toggle. Both should feel made by a product team: calm chrome, one accent, motion that answers the pointer, and nothing shown that does not work.

## Goals

- Every keyboard shortcut shown in the UI is one a browser lets a page receive.
- Memory is add-first: type, save, done; inspecting how a memory is retrieved stays available but secondary.
- One motion system: shared tokens, transform/opacity only, reduced-motion rests.

## Non-goals

- No new routes, no new dependencies, no backend changes.
- No rebrand: the sage-on-ink palette and Instrument Sans / Inter / JetBrains Mono stay.

## Constraints

- Browser-reserved combinations cannot be intercepted by a page: `⌘N`/`Ctrl+N` (new window), `⌘,` (Chrome settings on macOS), `⌘⇧M`/`Ctrl+Shift+M` (Chrome profile menu). Showing them is a promise the app cannot keep.
- Component sources may not contain raw colours or dimensional literals; geometry lives in `src/styles`.
- Existing tests pin the shortcut registry, the shortcut dialog count, the studio navigation strip, and the sync-status element.

## Approaches

1. **Keep the shortcuts, relabel them.** Rejected: they still do nothing in Chrome.
2. **Remove the three reserved shortcuts and every hint of them.** Chosen: no replacement keys are invented, because the ones that remain already cover the workspace.
3. **Rebuild Memory as a modal-only flow.** Rejected: a dialog hides the one job behind a click.

## Decisions

- New chat, Settings, and Dictation lose their shortcut entries and hints; their buttons and palette entries stay.
- Memory: inline add form (optional title, required content, category chips, `⌘/Ctrl+Enter` to save), then the list; the retrieval inspector stays on the right for the selected memory.
- A memory saved without a title gets one derived from its first line.
- The hybrid passage search becomes a trailing "Passages" toggle inside the search field instead of a stray chip beside the category filters.
