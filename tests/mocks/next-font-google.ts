/**
 * `next/font/google` is a build-time transform: the shipped package entry is
 * an empty placeholder that only Next's SWC loader rewrites at compile time.
 * Tests import `app/layout` directly under Vitest, so mirror the real API's
 * call shape here (wired via `resolve.alias` in vitest.config.ts).
 */
type FontOptions = { variable?: string; [key: string]: unknown };

const font =
  (name: string) =>
  (options: FontOptions = {}) => ({
    className: `${name}-className`,
    variable: options.variable ?? '',
    style: 'normal' as const,
  });

export const Instrument_Serif = font('Instrument_Serif');
export const Newsreader = font('Newsreader');
