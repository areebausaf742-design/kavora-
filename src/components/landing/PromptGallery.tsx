import Link from 'next/link';

import { CHAT_HREF, PROMPT_ROWS } from './content';
import { ArrowIcon } from './KavoraMark';

/**
 * Prompt discovery. On wide screens two rows drift in opposite directions
 * (CSS only, paused off-screen, on hover/focus and under reduced motion); on
 * small screens the same chips become a static grid. Each chip opens the
 * workspace. The composer has no URL prefill contract, so nothing is
 * pre-typed or sent.
 */
export function PromptGallery() {
  return (
    <section id="prompts" className="kl-section kl-prompts" aria-labelledby="kl-prompts-title">
      <div className="kl-container">
        <header className="kl-section-head kl-center" data-reveal>
          <p className="kl-eyebrow">Prompts</p>
          <h2 id="kl-prompts-title" className="kl-h2">
            Start with a question <span className="kl-serif-accent">worth asking.</span>
          </h2>
          <p className="kl-lede">A few of the ways people put a thinking partner to work.</p>
        </header>
      </div>

      <div className="kl-marquee" data-live data-reveal>
        {PROMPT_ROWS.map((row, rowIndex) => (
          <div
            key={rowIndex}
            className={rowIndex % 2 ? 'kl-marquee-row is-reverse' : 'kl-marquee-row'}
          >
            <ul className="kl-marquee-track">
              {[0, 1].map((copy) =>
                row.map((prompt) => (
                  <li key={`${copy}-${prompt.title}`} aria-hidden={copy === 1 ? true : undefined}>
                    <Link
                      href={CHAT_HREF}
                      className="kl-prompt"
                      tabIndex={copy === 1 ? -1 : undefined}
                    >
                      <span className="kl-prompt-title">{prompt.title}</span>
                      <span className="kl-prompt-hint">{prompt.hint}</span>
                      <ArrowIcon />
                    </Link>
                  </li>
                )),
              )}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
