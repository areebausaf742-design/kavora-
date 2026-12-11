import '@/styles/landing.css';

import { Capabilities } from './Capabilities';
import { Faq } from './Faq';
import { Features } from './Features';
import { FinalCta } from './FinalCta';
import { Hero } from './Hero';
import { LandingFooter } from './LandingFooter';
import { LandingNav } from './LandingNav';
import { Principles } from './Principles';
import { ProductShowcase } from './ProductShowcase';
import { PromptGallery } from './PromptGallery';
import { RevealObserver } from './RevealObserver';

/** Public landing page for `/`. The workspace itself lives at `/chat`. */
export function LandingPage() {
  return (
    <div className="kl-root">
      <a href="#kl-main" className="kl-skip">
        Skip to content
      </a>
      <LandingNav />
      <main id="kl-main">
        <Hero />
        <ProductShowcase />
        <Features />
        <PromptGallery />
        <Capabilities />
        <Principles />
        <Faq />
        <FinalCta />
      </main>
      <LandingFooter />
      <RevealObserver />
    </div>
  );
}
