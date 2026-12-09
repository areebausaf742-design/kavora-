import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = process.cwd();
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');
const workspace = read('src/components/layout/WorkspaceShell.tsx');
const shell = read('src/styles/shell.css');
const premium = read('src/styles/premium.css');
const chat = read('src/styles/chat.css');

function cssRule(source: string, selector: string) {
  const start = source.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`Missing CSS rule: ${selector}`);
  const end = source.indexOf('}', start);
  return source.slice(start, end + 1);
}

describe('chat composer layout', () => {
  it('fills the dynamic viewport and gives the message list the available scroll space', () => {
    // `h-[100dvh]` is the explicit arbitrary-value form of the dynamic viewport
    // height: the shell must size to the *visible* area, never to `100vh`,
    // which on mobile is taller than the screen once browser chrome is shown.
    expect(workspace).toContain('flex h-[100dvh]');
    expect(shell).toMatch(/\.kv-shell\s*\{[^}]*height:\s*var\(--kavora-vvh, 100dvh\);/);
    expect(chat).toMatch(
      /\.conversation-scroll\s*\{[^}]*overflow:\s*auto;[^}]*flex:\s*1;[^}]*min-height:\s*0;/,
    );
  });

  it('keeps the full-width dock at the bottom with only safe-area-aware bottom spacing', () => {
    const dock = cssRule(premium, '.kv-shell .kv-dock');
    expect(dock).toContain('width: 100%;');
    expect(dock).toContain('max-width: none;');
    expect(dock).toContain('flex: 0 0 auto;');
    expect(dock).toContain('margin-top: auto;');
    expect(dock).toContain('env(safe-area-inset-bottom, 0px)');
    expect(premium).toContain('padding: 6px 10px max(10px, env(safe-area-inset-bottom, 0px));');
  });

  it('docks the empty-state composer while leaving the greeting in the flexible area above it', () => {
    expect(workspace).toContain("'welcome kv-welcome items-center'");
    expect(workspace).toMatch(
      /<WelcomeGreeting animate=\{!hasEverSent\} \/>[\s\S]*?className="dock-anchor kv-dock mt-auto w-full shrink-0 bg-\[var\(--bg\)\]"/,
    );
    expect(workspace).not.toContain('kv-welcome-spacer');
    expect(premium).toMatch(
      /\.kv-shell main:has\(> \.kv-welcome\) \.kv-welcome\s*\{[^}]*min-height:\s*0;/,
    );
  });

  it('leaves enough scroll padding for the last message to clear the floating composer', () => {
    // pb-40 (10rem) — the `pb-40` tail pad on the message list container.
    expect(chat).toContain('padding: 24px 24px 10rem;');
    expect(chat).toContain('padding: 16px 16px 10rem;');
  });
});
