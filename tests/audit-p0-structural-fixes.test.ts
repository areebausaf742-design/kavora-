import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * P0 structural defects from the professional UI/UX audit:
 *
 * 1. `--font-display` / `--font-newsreader` fell back to Georgia because the
 *    families were never loaded — they must come from `next/font/google` with
 *    `display: swap` and a metric-adjusted (`size-adjust`) fallback.
 * 2. Five conflicting `.kv-composer-box` rules fought over the surface until
 *    the box painted the page background (`--bg`) — zero contrast. Exactly one
 *    flagship rule must own the box.
 * 3. Three column widths (720 / 760 / 560) misaligned the message list, the
 *    welcome column and the composer — all three read `--content-width: 680px`.
 * 4. The intro shader floated ~77px below the headline; it must sit exactly
 *    behind the greeting block at 0.5 (dark) / 0.35 (light) opacity in the
 *    warm `rgba(216,190,152,.30)` glow.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');

const layout = read('src/app/layout.tsx');
const tokens = read('src/styles/tokens.css');
const premium = read('src/styles/premium.css');
const composer = read('src/styles/composer.css');
const flagship = read('src/styles/composer-flagship.css');
const shell = read('src/styles/shell.css');
const chat = read('src/styles/chat.css');
const workspaceShell = read('src/components/layout/WorkspaceShell.tsx');

const darkBlock = tokens.slice(tokens.indexOf(':root {'), tokens.indexOf('.light {'));
const lightBlock = tokens.slice(tokens.indexOf('.light {'));

const tokenValue = (block: string, name: string) =>
  new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1].trim();

/** Line-anchored count of bare `.kv-composer-box {` base rules. */
const baseRuleCount = (css: string) =>
  (css.match(/(^|\n)\s*\.kv-composer-box\s*\{/g) ?? []).length;

/** The declaration block of the single flagship `.kv-composer-box` rule. */
const flagshipBoxRule = (): string => {
  const match = /^\.kv-composer-box\s*\{([^}]*)\}/m.exec(composer);
  if (!match) throw new Error('composer.css has no base .kv-composer-box rule');
  return match[1];
};

describe('P0.1 — Instrument Serif and Newsreader load through next/font/google', () => {
  it('imports both families from next/font/google with display swap', () => {
    expect(layout).toMatch(
      /import\s*\{[^}]*Instrument_Serif[^}]*\}\s*from\s*'next\/font\/google'/,
    );
    expect(layout).toMatch(/import\s*\{[^}]*Newsreader[^}]*\}\s*from\s*'next\/font\/google'/);
    expect(layout).toMatch(/Instrument_Serif\(\{[^}]*display:\s*'swap'/);
    expect(layout).toMatch(/Newsreader\(\{[^}]*display:\s*'swap'/);
  });

  it('exposes both CSS variables and never disables the size-adjust fallback', () => {
    expect(layout).toMatch(/variable:\s*'--font-instrument-serif'/);
    expect(layout).toMatch(/variable:\s*'--font-newsreader'/);
    // `adjustFontFallback` emits the size-adjusted @font-face fallback that
    // prevents the Georgia swap from shifting the headline.
    expect(layout).not.toMatch(/adjustFontFallback:\s*false/);
  });

  it('wires --font-display to the loaded Instrument Serif variable', () => {
    expect(premium).toMatch(/--font-display:\s*var\(--font-instrument-serif\)\s*;/);
    // The hardcoded Georgia-first stack is what fell back to Georgia.
    expect(premium).not.toMatch(/--font-display:\s*'Instrument Serif'/);
    // The dead family-name declaration is replaced by the next/font variable.
    expect(tokens).not.toContain("--font-newsreader: 'Newsreader Variable'");
  });
});

describe('P0.2 — one flagship .kv-composer-box rule with real surface contrast', () => {
  it('keeps exactly one base rule in composer.css and none in the other layers', () => {
    expect(baseRuleCount(composer)).toBe(1);
    expect(baseRuleCount(flagship)).toBe(0);
    expect(baseRuleCount(premium)).toBe(0);
    // The two conflicting premium overrides (`.kv-shell .kv-composer-box,
    // .kv-shell .kv-composer-box:hover`) are gone.
    expect(premium).not.toMatch(
      /\.kv-shell \.kv-composer-box,\s*\.kv-shell \.kv-composer-box:hover\s*\{/,
    );
    // The light-theme duplicate is folded into the flagship rule.
    expect(composer).not.toMatch(/:where\(\[data-theme='light'\], \.light\) \.kv-composer-box\s*\{/);
  });

  it('separates the box from the page with an elevated surface and a solid border', () => {
    const block = flagshipBoxRule();
    expect(block).toMatch(/background:\s*var\(--elevated\)/);
    expect(block).toMatch(/border:\s*1px solid var\(--border\)/);
    expect(block).toMatch(/border-radius:\s*var\(--radius-composer\)/);
    // Own stacking context so the pre-rendered elevation layers stay above the
    // dock background.
    expect(block).toMatch(/isolation:\s*isolate/);
    // The surface must actually differ from the page background in both themes.
    expect(tokenValue(darkBlock, 'elevated')).not.toBe(tokenValue(darkBlock, 'bg'));
    expect(tokenValue(lightBlock, 'elevated')).not.toBe(tokenValue(lightBlock, 'bg'));
  });
});

describe('P0.3 — one 680px content column for list, welcome, and composer', () => {
  it('defines --content-width: 680px once', () => {
    expect(tokenValue(darkBlock, 'content-width')).toBe('680px');
    expect(lightBlock).not.toContain('--content-width');
  });

  it('reads the shared width on all three surfaces', () => {
    expect(chat).toMatch(/\.message-list\.kv-msg-list\s*\{[^}]*max-width:\s*var\(--content-width\)/);
    expect(premium).toMatch(
      /\.kv-shell main:has\(> \.kv-welcome\) \.kv-welcome\s*\{[^}]*max-width:\s*var\(--content-width\)/,
    );
    expect(shell).toMatch(/\.kv-welcome\s*\{[^}]*max-width:\s*var\(--content-width\)/);
    expect(composer).toMatch(/\.kv-composer-root\s*\{[^}]*max-width:\s*var\(--content-width\)/);
  });

  it('retires the three conflicting hardcoded widths', () => {
    expect(composer).not.toMatch(/max-width:\s*760px/);
    expect(shell).not.toMatch(/max-width:\s*760px/);
    expect(premium).not.toMatch(/max-width:\s*(760|560)px/);
    expect(premium).not.toContain('var(--composer-width)');
    expect(tokens).not.toContain('--composer-width');
  });
});

describe('P0.4 — intro shader anchored behind the headline', () => {
  it('mounts the shader inside a greeting anchor instead of a full-stage floater', () => {
    expect(workspaceShell).toMatch(/className="kv-greeting-anchor"[\s\S]*?<IntroShader/);
    expect(workspaceShell).not.toContain('kv-empty-stage');
    expect(shell).not.toContain('.kv-empty-stage');
    expect(shell).toMatch(/\.kv-greeting-anchor\s*\{[^}]*position:\s*relative/);
    expect(shell).toMatch(/\.kv-intro-shader\s*\{[^}]*position:\s*absolute/);
    // The greeting paints above the absolutely positioned glow.
    expect(shell).toMatch(/\.kv-greeting-anchor\s+\.kv-greeting\s*\{[^}]*z-index:\s*1/);
  });

  it('fades to the themed opacity with the warm premium glow color', () => {
    expect(tokenValue(darkBlock, 'kv-shader-opacity')).toBe('0.5');
    expect(tokenValue(lightBlock, 'kv-shader-opacity')).toBe('0.35');
    expect(shell).toMatch(
      /@keyframes kv-shader-fade-in[\s\S]*?to\s*\{\s*opacity:\s*var\(--kv-shader-opacity\)/,
    );
    expect(shell).not.toMatch(/opacity:\s*0\.28/);
    expect(shell).toMatch(/rgba\(216,\s*190,\s*152,\s*\.30\)/);
  });
});
