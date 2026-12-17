# Kavora UI audit — 17 December 2026

## Scope and method

Reviewed the production workspace at `https://kavora-lyart.vercel.app` in a live browser session. Captured desktop and mobile page states, then measured layout geometry and interactive controls at 320×720, 360×800, 390×844, 430×932, 768×1024, 1024×768, and 1440×900. Checked the welcome state, composer overflow menu, semantic landmarks, accessible names, and visible control hit areas.

## Findings

### Fixed in this change

1. **Primary composer lacked a visible surface.** The flagship redesign explicitly reset the composer to a transparent background, zero border, and no shadow. That removed the visual boundary around the most important interaction and made the input blend into the page. Restored a restrained surface token, hairline border, soft existing composer shadow, and clearer hover/focus-within states. This uses the existing dark/light theme tokens rather than introducing a new palette.
2. **Private-session action had inconsistent target sizing.** The topbar private action relied on coarse-pointer media rules for its 44px target. On hybrid devices whose primary pointer reports as fine, it could remain only text-height. It now has a consistent 44px minimum target on every device.

### Verified behavior retained

- No document-level horizontal overflow at any measured viewport, including 320px wide.
- The welcome greeting and composer remain centered in the content column; the desktop sidebar collapses to a 64px rail at tablet widths.
- Composer controls remain within the viewport at 320px; mobile mode controls intentionally move into the More options menu to avoid toolbar wrapping.
- The More options menu exposes Attach file, Plugins, Web Search, Deep Research, and Think longer. All five menu rows measured 44px high.
- The visible interactive elements inspected had accessible names. Primary composer buttons measured 44×44px; the model picker and voice/dictation controls also retained their intended hit areas.
- The page exposes named Threads navigation, Workspace controls header, and a main landmark. The welcome page uses a product H1 followed by section-level H2 headings.
- CommandPalette is already dynamically imported; no additional runtime dependency or client bundle was added.

## Responsive measurements

| Viewport | Document size | Main region | Composer width | Horizontal overflow |
|---|---:|---:|---:|---|
| 320×720 | 320×720 | 320×664 | 288px | None |
| 360×800 | 360×800 | 360×744 | 328px | None |
| 390×844 | 390×844 | 390×788 | 358px | None |
| 430×932 | 430×932 | 430×876 | 398px | None |
| 768×1024 | 768×1024 | 704×968 (64px rail) | 672px | None |
| 1024×768 | 1024×768 | 960×712 (64px rail) | 680px | None |
| 1440×900 | 1440×900 | 1192×844 (248px sidebar) | 680px | None |

## Performance notes

The first-load browser sample exposed 27 resource entries, including 18 Next.js JavaScript resources, 3 CSS resources, 2 font resources, and 1 image. The navigation entry reported 8.7KB transfer for the HTML document; per-resource transfer sizes were not exposed by the browser because the relevant entries were cross-origin/opaque. No defensible JS bundle-size or Core Web Vitals conclusion can be made from this sample. This change adds CSS only and no dependency or JavaScript payload.

## Remaining verification

- CI typecheck, lint, unit tests, and production build must pass on the PR.
- Vercel preview should be visually checked after the CSS change is deployed.
- A true touch-enabled device pass and automated axe/Lighthouse run were not available in this browser session; the measured viewport checks are not a substitute for those tests.
