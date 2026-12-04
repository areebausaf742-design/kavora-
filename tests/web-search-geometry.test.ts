import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const tokens = readFileSync(join(root, 'src/styles/tokens.css'), 'utf8');
const shellCss = readFileSync(join(root, 'src/styles/shell.css'), 'utf8');
const composerCss = readFileSync(join(root, 'src/styles/composer.css'), 'utf8');
const chatCss = readFileSync(join(root, 'src/styles/chat.css'), 'utf8');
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

  it('uses a centered, responsive composer column and pill radius', () => {
    expect(composerCss).toMatch(
      /\.kv-composer-root\s*\{[^}]*width:\s*100%;[^}]*max-width:\s*560px;/,
    );
    expect(composerCss).toMatch(/\.kv-composer-box\s*\{[^}]*border-radius:\s*32px;/);
  });

  it('keeps composer actions aligned in the input row', () => {
    expect(composerCss).toMatch(
      /\.kv-composer-box\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/,
    );
    expect(composerCss).toMatch(
      /\.kv-composer-actions\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/,
    );
  });

  it('uses the shared 12px source row radius and hairline border', () => {
    expect(declared('radius-md')).toBe('12px');
    expect(chatCss).toMatch(
      /\.kv-src-row\s*\{[\s\S]*?border-radius:\s*12px[\s\S]*?border:\s*1px solid var\(--hairline\)/,
    );
  });

  it('keeps the message input labelled without the retired search control', () => {
    expect(composer).toContain('htmlFor="composer-message"');
    expect(composer).toContain('placeholder="Ask anything"');
    expect(composer).not.toContain('aria-label="Web Search"');
  });

  it('honors reduced motion across shell, composer, and chat animations', () => {
    expect(composerCss).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(chatCss).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(shellCss).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
  });
});
