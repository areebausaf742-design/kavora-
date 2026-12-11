import Link from 'next/link';

import { ComposerLink } from './ComposerLink';
import { CHAT_HREF } from './content';
import { ArrowIcon } from './KavoraMark';

export function FinalCta() {
  return (
    <section className="kl-final" aria-labelledby="kl-final-title">
      <div className="kl-final-glow" aria-hidden="true" />
      <div className="kl-container kl-final-inner" data-reveal>
        <h2 id="kl-final-title" className="kl-final-title">
          Your next idea <span className="kl-serif-accent">starts here.</span>
        </h2>
        <div className="kl-streak kl-streak-final" aria-hidden="true" data-live />
        <p className="kl-lede kl-center-text">Open the workspace and ask the first question.</p>
        <div className="kl-final-composer">
          <ComposerLink label="Open Kavora and start a conversation" />
        </div>
        <Link href={CHAT_HREF} className="kl-btn kl-btn-primary kl-btn-lg">
          Open Kavora
          <ArrowIcon />
        </Link>
      </div>
    </section>
  );
}
