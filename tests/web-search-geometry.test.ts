import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const tokens = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8');
const styles = readFileSync(join(root, 'src/styles/workspace.css'), 'utf8');
const composer = readFileSync(join(root, 'src/components/chat/ComposerDock.tsx'), 'utf8');

const declared = (name: string, source = tokens) =>
  new RegExp(`--${name}:\\s*([^;]+);`).exec(source)?.[1].trim();

describe('composer and web-search geometry contract (16px root)', () => {
  it.each([
    ['composer-padding-x', '0.75rem'], // 12px
    ['composer-padding-y', '0.75rem'], // 12px
    ['composer-input-min', '2.5rem'], // 40px
    ['composer-toolbar-gap', '0.25rem'], // 4px
    ['composer-toolbar-height', '2.25rem'], // 36px
    ['composer-control-gap', '0.5rem'], // 8px
    ['search-control-height', '2rem'], // 32px
    ['search-control-padding-x', '0.75rem'], // 12px
    ['search-icon-size', '1rem'], // 16px
    ['message-line-height', '1.7rem'], // 27.2px body line height
    ['source-card-border', '1px'],
    ['duration-focus', '120ms'],
    ['duration-search-status', '160ms'],
    ['duration-search-panel', '180ms'],
  ])('defines --%s as %s', (name, value) => {
    expect(declared(name)).toBe(value);
  });

  it('keeps the 768px outer column with 24px gutters (720px inner width)', () => {
    expect(declared('col-width', styles)).toBe('48rem');
    expect(declared('col-gutter', styles)).toBe('1.5rem');
    expect(styles).toContain('--composer-radius:1.5rem');
  });

  it('keeps the search control on one row and out of the composer height budget', () => {
    expect(styles).toMatch(/\.composer-options\{flex-wrap:nowrap;min-width:0\}/);
    expect(styles).toMatch(/\.web-search-toggle\{[^}]*height:var\(--search-control-height\)/);
    expect(styles).toMatch(/\.composer-toolbar\{min-height:var\(--composer-toolbar-height\)\}/);
  });

  it('uses the shared 12px source radius and a 1px border', () => {
    expect(declared('radius-md')).toBe('12px');
    expect(styles).toMatch(
      /\.source-card\{[^}]*border:var\(--source-card-border\) solid[^}]*border-radius:var\(--radius-md\)/,
    );
  });

  it('keeps the search label readable on wide screens and compact on phones', () => {
    expect(styles).toMatch(/@media \(max-width:30rem\)\{\s*\.web-search-label\{display:none\}/);
    expect(composer).toContain('aria-label="Web Search"');
    expect(composer).toContain('aria-pressed={webSearch}');
  });

  it('honors reduced motion for the search animations', () => {
    expect(styles).toMatch(
      /@media \(prefers-reduced-motion:reduce\)\{\s*\.search-status-dot,\.source-list\{animation:none!important\}/,
    );
  });
});
