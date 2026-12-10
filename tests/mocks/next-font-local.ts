/**
 * `next/font/local` is a build-time transform that Vitest cannot execute.
 * Return the small runtime shape used by the root layout in tests.
 */
type LocalFontOptions = { variable?: string; [key: string]: unknown };

export default function localFont(options: LocalFontOptions = {}) {
  return {
    className: 'local-font-className',
    variable: options.variable ?? '',
    style: 'normal' as const,
  };
}
