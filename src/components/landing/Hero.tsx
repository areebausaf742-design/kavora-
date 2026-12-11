import Link from 'next/link';

import { ComposerLink } from './ComposerLink';
import { CHAT_HREF } from './content';
import { InkHeadline } from './InkHeadline';
import { ArrowIcon } from './KavoraMark';

export function Hero() {
  return (
    <section className="kl-hero" aria-labelledby="kl-hero-title">
      <div className="kl-hero-glow" aria-hidden="true" />
      <div className="kl-container kl-hero-inner">
        <p className="kl-eyebrow kl-hero-eyebrow">
          <span className="kl-eyebrow-dot" aria-hidden="true" />
          The AI workspace for serious work
        </p>

        <InkHeadline
          id="kl-hero-title"
          className="kl-hero-title"
          lines={[{ text: 'Think deeper.' }, { text: 'Go further.', accent: true }]}
        />
        <div className="kl-streak" aria-hidden="true" />

        <p className="kl-hero-sub">
          An AI workspace for research, reasoning, building, and everything in between.
        </p>

        <div className="kl-hero-ctas">
          <Link href={CHAT_HREF} className="kl-btn kl-btn-primary kl-btn-lg">
            Open Kavora
            <ArrowIcon />
          </Link>
          <a href="#product" className="kl-btn kl-btn-ghost kl-btn-lg">
            Explore the product
          </a>
        </div>

        <div className="kl-hero-composer">
          <ComposerLink />
        </div>
      </div>
    </section>
  );
}
