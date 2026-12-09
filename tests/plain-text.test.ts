import { describe, expect, it } from 'vitest';
import { PlainTextSanitizer, sanitizePlainText } from '@/lib/ai/plain-text';

describe('plain text LaTeX stripping', () => {
  it('unwraps inline dollar math', () => {
    expect(sanitizePlainText('$n = c / v$')).toBe('n = c / v');
  });

  it('converts commands and subscripts inside dollar math', () => {
    expect(sanitizePlainText('$n_1 \\sin(\\theta_1) = n_2 \\sin(\\theta_2)$')).toBe(
      'n1 sin(theta1) = n2 sin(theta2)'
    );
  });

  it('leaves no dollar signs in a normal answer', () => {
    expect(sanitizePlainText('The refractive index is $n = c / v$, where $c$ is the speed of light.')).toBe(
      'The refractive index is n = c / v, where c is the speed of light.'
    );
  });

  it('leaves currency untouched', () => {
    expect(sanitizePlainText('It costs $5 and $20')).toBe('It costs $5 and $20');
  });

  it('leaves fenced code blocks untouched', () => {
    const source = ['```bash', 'echo "$HOME" && cat \\tmp\\file', '```', 'done'].join('\n');
    expect(sanitizePlainText(source)).toBe(source);
  });

  it('can preserve report headings and bullet prefixes across streaming chunks', () => {
    const sanitizer = new PlainTextSanitizer({ preserveMarkdownStructure: true });
    const chunks = [
      '## Find',
      'ings\n- First result\n* Second ',
      'result\n  + Nested point\nA formula: $x_1$\n',
      '[Source](https://example.com/a_b)',
    ];
    const output = chunks.map((chunk) => sanitizer.push(chunk)).join('') + sanitizer.push('', true);
    expect(output).toBe(
      '## Findings\n- First result\n* Second result\n  + Nested point\nA formula: x1\n[Source](https://example.com/a_b)',
    );
    // Ordinary, non-search turns keep the existing plain-text behavior.
    expect(sanitizePlainText('## Findings\n- First result')).toBe('Findings\nFirst result');
  });

  it('keeps citations and markdown links', () => {
    expect(sanitizePlainText('Growth is slowing [1]. See [the report](https://example.com/a_b).')).toBe(
      'Growth is slowing [1]. See [the report](https://example.com/a_b).'
    );
  });

  it('drops blank $$ delimiters and unwraps single-line blocks', () => {
    expect(sanitizePlainText('$$\n$$')).toBe('');
    expect(sanitizePlainText('$$n = \\frac{c}{v}$$')).toBe('n = (c)/(v)');
  });

  it('tracks multi-line $$ blocks and converts symbols', () => {
    const out = new PlainTextSanitizer().push('$$\n\\pi \\approx 3.14 \\cdot 1 \\leq x^2\n$$\nplain', true);
    expect(out).toBe('pi ≈ 3.14 × 1 <= x²\nplain');
  });
});
