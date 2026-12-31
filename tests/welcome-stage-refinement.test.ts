import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const stage = read('src/styles/welcome-stage.css');
const mobile = read('src/styles/composer-mobile-polish.css');
const shell = read('src/components/layout/WorkspaceShell.tsx');
const globals = read('src/app/globals.css');
const tokens = read('src/styles/tokens.css');

function color(block: string, name: string) {
  const value = new RegExp(`--${name}:\\s*(#[a-f0-9]{6});`, 'i').exec(block)?.[1];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
}

function luminance(hex: string) {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255);
  const linear = channels.map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}

function contrast(a: string, b: string) {
  const values = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

describe('focused neutral workspace composition', () => {
  it('removes the unused GPU module from the welcome path', () => {
    expect(shell).not.toContain('WelcomeSculpture');
    expect(shell).not.toContain('welcome-sculpture.css');
  });

  it('groups the heading and composer without fixed viewport offsets', () => {
    expect(stage).toMatch(/\.kv-shell \.chat-main.is-empty > \.kv-welcome\s*\{[^}]*justify-content: center;/);
    expect(stage).toContain('overflow-y: auto;');
    expect(stage).toContain('font-family: var(--font-display);');
    expect(stage).toContain('text-wrap: balance;');
    expect(stage).toContain("html[data-keyboard-open='true']");
    expect(stage).toContain('@media (max-height: 560px)');
    expect(shell).toMatch(/\{composer\}[\s\S]*kv-welcome-shortcuts/);
  });

  it('keeps neutral focus boundaries and never brings back a glow', () => {
    for (const css of [stage, mobile]) {
      expect(css).not.toContain('conic-gradient');
      expect(css).not.toContain('--kv-beam');
      expect(css).not.toContain('--kv-glow');
    }
    expect(stage).toContain('border: 1px solid var(--composer-border);');
    expect(stage).toContain('border-color: var(--composer-focus-border);');
    expect(stage).toContain('content: none;');
    expect(stage).toContain('@media (prefers-reduced-motion: reduce)');
  });

  it('uses the actual composer width to retain touch controls and compact model labels', () => {
    expect(mobile).toContain('@container (max-width: 680px)');
    expect(mobile).toContain('@container (max-width: 420px)');
    expect(mobile).toMatch(/kv-composer-secondary-tool\s*\{[^}]*display: none;/);
    expect(mobile).toMatch(/kv-composer-active-modes\s*\{[^}]*display: flex;/);
    expect(mobile).toMatch(/kv-composer-model-name-compact\s*\{[^}]*display: inline;/);
    expect(stage).toContain('min-height: 44px;');
    expect(globals.indexOf("@import '../styles/composer-mobile-polish.css'")).toBeGreaterThan(globals.indexOf("@import '../styles/welcome-stage.css'"));
  });
});

describe('composer theme parity', () => {
  const split = tokens.indexOf("[data-theme='light']");
  const themes = [{ name: 'dark', block: tokens.slice(0, split) }, { name: 'light', block: tokens.slice(split) }];

  it.each(themes)('has neutral, legible $name surfaces and focus', ({ block }) => {
    for (const name of ['composer-surface', 'composer-border', 'composer-focus-border']) {
      const value = color(block, name);
      expect(value.slice(1, 3)).toBe(value.slice(3, 5));
      expect(value.slice(3, 5)).toBe(value.slice(5, 7));
    }
    const surface = color(block, 'composer-surface');
    expect(contrast(surface, color(block, 'text'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(surface, color(block, 'text-muted'))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(surface, color(block, 'composer-focus-border'))).toBeGreaterThanOrEqual(3);
  });
});
