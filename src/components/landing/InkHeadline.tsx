import { Fragment, type CSSProperties } from 'react';

type Line = { text: string; accent?: boolean };

/**
 * Editorial headline whose letters settle into place like ink.
 *
 * Server-rendered: each glyph is a span with its stagger index in a CSS
 * variable, and `landing.css` runs one short keyframe per glyph. Screen
 * readers get the plain sentence through `aria-label`; the glyph spans are
 * hidden from the accessibility tree.
 */
export function InkHeadline({
  lines,
  as: Tag = 'h1',
  className,
  id,
}: {
  lines: Line[];
  as?: 'h1' | 'h2';
  className?: string;
  id?: string;
}) {
  const label = lines.map((line) => line.text).join(' ');
  let index = 0;

  return (
    <Tag className={['kl-ink', className].filter(Boolean).join(' ')} aria-label={label} id={id}>
      {lines.map((line, lineIndex) => (
        <span
          key={lineIndex}
          className={line.accent ? 'kl-ink-line kl-ink-accent' : 'kl-ink-line'}
          aria-hidden="true"
        >
          {line.text.split(' ').map((word, wordIndex, words) => (
            <Fragment key={wordIndex}>
              <span className="kl-ink-word">
                {Array.from(word).map((char, charIndex) => {
                  const style = { '--i': index++ } as CSSProperties;
                  return (
                    <span key={charIndex} className="kl-ink-char" style={style}>
                      {char}
                    </span>
                  );
                })}
              </span>
              {/* Real space outside the inline-block word so it never collapses. */}
              {wordIndex < words.length - 1 ? ' ' : null}
            </Fragment>
          ))}
        </span>
      ))}
    </Tag>
  );
}
