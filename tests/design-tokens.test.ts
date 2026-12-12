import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const projectRoot = process.cwd();
const tokenSource = readFileSync(join(projectRoot, 'src/styles/tokens.css'), 'utf8');
const componentRoot = join(projectRoot, 'src/components');

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    return entry.isDirectory()
      ? listSourceFiles(path)
      : /\.(?:ts|tsx|css)$/.test(entry.name)
        ? [path]
        : [];
  });
}

function readColor(block: string, token: string) {
  const match = block.match(new RegExp(`--${token}:\\s*(#[\\da-f]{6})`, 'i'));
  if (!match) throw new Error(`Missing color token: ${token}`);
  return match[1];
}

function luminance(hex: string) {
  const channels =
    hex
      .slice(1)
      .match(/.{2}/g)
      ?.map((channel) => Number.parseInt(channel, 16) / 255) ?? [];
  const linear = channels.map((channel) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrastRatio(first: string, second: string) {
  const [lighter, darker] = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

describe('design token contract', () => {
  it('keeps raw color and dimensional values out of component sources', () => {
    const sourceFiles = listSourceFiles(componentRoot);
    expect(sourceFiles.length).toBeGreaterThan(0);

    for (const file of sourceFiles) {
      const source = readFileSync(file, 'utf8');
      expect(source, file).not.toMatch(/#[\da-f]{3,8}\b/i);
      expect(source, file).not.toMatch(/\b\d+(?:\.\d+)?(?:px|rem|em|ms)\b/i);
    }
  });

  it.each([
    { name: 'dark', start: tokenSource.indexOf(':root {') },
    { name: 'light', start: tokenSource.indexOf('.light {') },
  ])('keeps $name theme text and accent contrast accessible', ({ name, start }) => {
    expect(start, `${name} theme token block`).toBeGreaterThanOrEqual(0);
    const end =
      name === 'dark' ? tokenSource.indexOf('.light {') : tokenSource.indexOf('\n  }', start);
    const theme = tokenSource.slice(start, end);
    const background = readColor(theme, 'bg');
    const text = readColor(theme, 'text');
    const muted = readColor(theme, 'text-muted');
    const accent = readColor(theme, 'accent');
    const accentHover = readColor(theme, 'accent-hover');
    const accentForeground = readColor(theme, 'accent-contrast');

    expect(contrastRatio(text, background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(muted, background)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(accentForeground, accent)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(accentForeground, accentHover)).toBeGreaterThanOrEqual(4.5);

    for (const token of ['danger', 'success', 'warning']) {
      expect(contrastRatio(readColor(theme, token), background)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('motion token contract', () => {
  const shellSource = readFileSync(join(projectRoot, 'src/styles/shell.css'), 'utf8');

  it('defines one shared motion system', () => {
    for (const token of [
      '--ease-enter',
      '--ease-exit',
      '--duration-instant',
      '--duration-base',
      '--duration-slow',
      '--duration-enter',
      '--stagger',
    ]) {
      expect(tokenSource, token).toMatch(new RegExp(`${token}:\\s*[^;]+;`));
    }
    // Every duration in the token file is expressed in milliseconds; no seconds.
    const durations = [
      ...tokenSource.matchAll(
        /--duration-(?:instant|fast|base|slow|enter|focus|menu):\s*([^;]+);/g,
      ),
    ].map((m) => m[1].trim());
    expect(durations.length).toBeGreaterThan(0);
    for (const value of durations) expect(value, value).toMatch(/^\d+ms$/);
  });

  it('animates the welcome once and rests under reduced motion', () => {
    expect(shellSource).toMatch(/@keyframes kv-rise/);
    expect(shellSource).toMatch(/\.kv-welcome-inner\s*\{[^}]*animation:\s*kv-rise/);
    expect(shellSource).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*?animation: none !important/,
    );
  });

  it('moves transform and opacity only in its keyframes', () => {
    const frames = [...shellSource.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?\n\})/g)];
    expect(frames.length).toBeGreaterThan(0);
    const banned = /\b(?:width|height|top|left|right|bottom|margin|padding)\s*:/;
    for (const [, name, body] of frames) {
      expect(banned.test(body), `${name} animates layout`).toBe(false);
    }
  });
});
