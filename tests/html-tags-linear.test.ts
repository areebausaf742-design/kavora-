import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
  findClosingTag,
  replaceHtmlComments,
  replacePairedElements,
  replaceSelfClosingTags,
  replaceTags,
} from '@/lib/html-tags';
import { htmlToText as pageHtmlToText } from '@/server/search/page-fetcher';
import { htmlToText as attachmentHtmlToText } from '@/server/attachments/text';

/** The regex forms the helpers replace, kept here to prove equivalence. */
const LEGACY = {
  tags: (input: string, replacement: string) => input.replace(/<[^>]+>/g, replacement),
  comments: (input: string, replacement: string) => input.replace(/<!--[\s\S]*?-->/g, replacement),
  paired: (input: string, names: string[], replacement: string) =>
    input.replace(
      new RegExp(`<(${names.join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1\\s*>`, 'gi'),
      replacement,
    ),
  selfClosing: (input: string, names: string[], replacement: string) =>
    input.replace(new RegExp(`<(${names.join('|')})\\b[^>]*\\/>`, 'gi'), replacement),
};

/** Markup assembled from fragments, so most inputs are well formed. */
const markup = fc
  .array(
    fc.oneof(
      fc.constant('<p>'),
      fc.constant('</p>'),
      fc.constant('<div class="main content">'),
      fc.constant('</div>'),
      fc.constant('<br/>'),
      fc.constant('<w:tab/>'),
      fc.constant('<!-- note -->'),
      fc.constant('<script>alert(1)</script>'),
      fc.constant('<STYLE>a{}</STYLE>'),
      fc.constant('<nav>menu</nav>'),
      fc.constant('<title>Hello &amp; welcome</title>'),
      fc.constant('<main>'),
      fc.constant('</main>'),
      fc.constant('<title>'),
      fc.constant('<script>'),
      fc.constant('<!--'),
      fc.constant('<'),
      fc.constant('>'),
      fc.constant('<>'),
      fc.constant('</'),
      fc.constant('</title >'),
      fc.constant('text'),
      fc.constant(' &amp; '),
      fc.constant('\n'),
      fc.constant('<a href="x">'),
      fc.constant('<a'),
      fc.constant('<nav '),
      fc.constant('<w:tab '),
      fc.constant('/>'),
    ),
    { maxLength: 40 },
  )
  .map((parts) => parts.join(''));

describe('linear html helpers match the regex forms they replace', () => {
  it('replaceTags', () => {
    fc.assert(
      fc.property(markup, fc.constantFrom(' ', '', '\n'), (input, replacement) => {
        expect(replaceTags(input, replacement)).toBe(LEGACY.tags(input, replacement));
      }),
    );
  });

  it('replaceHtmlComments', () => {
    fc.assert(
      fc.property(markup, (input) => {
        expect(replaceHtmlComments(input, ' ')).toBe(LEGACY.comments(input, ' '));
      }),
    );
  });

  it('replacePairedElements', () => {
    fc.assert(
      fc.property(markup, (input) => {
        expect(replacePairedElements(input, ['script', 'style', 'nav', 'title'], ' ')).toBe(
          LEGACY.paired(input, ['script', 'style', 'nav', 'title'], ' '),
        );
      }),
    );
  });

  it('replaceSelfClosingTags', () => {
    fc.assert(
      fc.property(markup, (input) => {
        expect(replaceSelfClosingTags(input, ['w:tab', 'w:br'], '\t')).toBe(
          LEGACY.selfClosing(input, ['w:tab', 'w:br'], '\t'),
        );
      }),
    );
  });

  it('findClosingTag mirrors the closing-tag regexes', () => {
    fc.assert(
      fc.property(markup, (input) => {
        const named = /<\/p\s*>/i.exec(input);
        const any = /<\/[a-z]+\s*>/i.exec(input);
        const namedResult = findClosingTag(input, 0, 'p');
        const anyResult = findClosingTag(input, 0, null);
        expect(namedResult?.start).toBe(named?.index);
        expect(namedResult?.end).toBe(named ? named.index + named[0].length : undefined);
        expect(anyResult?.start).toBe(any?.index);
        expect(anyResult?.end).toBe(any ? any.index + any[0].length : undefined);
      }),
    );
  });
});

describe('html to text stays linear on hostile markup', () => {
  // Before the linear helpers this input took ~8.7 s (time quadrupled with size).
  const hostile = '<nav '.repeat(40_000);

  it('page reader finishes a 200 KB unterminated-tag body quickly', () => {
    const started = performance.now();
    // Unterminated tags are literal text; the point is only how fast this runs.
    expect(pageHtmlToText(hostile).startsWith('<nav <nav')).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('attachment text extraction finishes a 200 KB unterminated-tag body quickly', () => {
    const started = performance.now();
    expect(attachmentHtmlToText(hostile).startsWith('<nav <nav')).toBe(true);
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('unterminated comment openers do not rescan the input', () => {
    const started = performance.now();
    expect(replaceHtmlComments('<!--'.repeat(50_000), ' ')).toBe('<!--'.repeat(50_000));
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('openers without a closing tag are not rescanned', () => {
    const started = performance.now();
    expect(replacePairedElements('<script>'.repeat(50_000), ['script'], ' ')).toBe(
      '<script>'.repeat(50_000),
    );
    expect(performance.now() - started).toBeLessThan(1_000);
  });

  it('keeps reading well-formed pages', () => {
    const html =
      '<html><head><title>Report &amp; notes</title><style>x{}</style></head><body>' +
      '<nav>Home</nav><main><h1>Heading</h1><p>First &lt;paragraph&gt;.</p><script>bad()</script>' +
      '<p>Second<br>line</p></main><footer>bye</footer></body></html>';
    const text = pageHtmlToText(html);
    expect(text).toContain('Heading');
    expect(text).toContain('First <paragraph>.');
    expect(text).toContain('Second\nline');
    expect(text).not.toContain('bad()');
    expect(text).not.toContain('Home');
    expect(text).not.toContain('bye');
    expect(attachmentHtmlToText('<p>a<b>bold</b></p><script>x</script>')).toContain('a bold');
  });
});
