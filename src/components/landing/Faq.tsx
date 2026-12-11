import { FAQ_ITEMS } from './content';

/**
 * Native <details>/<summary> accordion: keyboard and screen-reader support
 * come from the platform, and it works without JavaScript. The open/close
 * height transition uses `::details-content` where supported (landing.css).
 */
export function Faq() {
  return (
    <section id="faq" className="kl-section" aria-labelledby="kl-faq-title">
      <div className="kl-container kl-faq-grid">
        <header className="kl-section-head" data-reveal>
          <p className="kl-eyebrow">FAQ</p>
          <h2 id="kl-faq-title" className="kl-h2">
            Questions, <span className="kl-serif-accent">answered.</span>
          </h2>
          <p className="kl-lede">
            The short version. The <a href="/privacy">Privacy</a> page covers data in detail.
          </p>
        </header>
        <div className="kl-faq" data-reveal>
          {FAQ_ITEMS.map((item) => (
            <details key={item.q} className="kl-faq-item">
              <summary>
                <h3>{item.q}</h3>
                <span className="kl-faq-icon" aria-hidden="true" />
              </summary>
              <div className="kl-faq-answer">
                <p>{item.a}</p>
              </div>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
