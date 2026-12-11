'use client';

import { useEffect } from 'react';

/**
 * One IntersectionObserver for the whole landing page.
 *
 * - `[data-reveal]` elements get `data-revealed="true"` once, the first time
 *   they enter the viewport (CSS does the animation).
 * - `[data-live]` elements get `data-visible` toggled on and off, so looping
 *   CSS animations (the prompt marquee, the streak) pause off-screen.
 *
 * Hidden-until-revealed styles only apply under `.kl-root[data-reveal-ready]`,
 * which this component sets, so the page stays fully visible without JS.
 */
export function RevealObserver() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('.kl-root');
    if (!root || typeof IntersectionObserver === 'undefined') return;

    const reveal = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          (entry.target as HTMLElement).dataset.revealed = 'true';
          reveal.unobserve(entry.target);
        }
      },
      { rootMargin: '0px 0px -8% 0px', threshold: 0.12 },
    );

    const live = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        (entry.target as HTMLElement).dataset.visible = entry.isIntersecting ? 'true' : 'false';
      }
    });

    root.querySelectorAll<HTMLElement>('[data-reveal]').forEach((el) => {
      // Already on screen at load: show without waiting for a scroll.
      const rect = el.getBoundingClientRect();
      if (rect.top < window.innerHeight && rect.bottom > 0) el.dataset.revealed = 'true';
      else reveal.observe(el);
    });
    root.querySelectorAll<HTMLElement>('[data-live]').forEach((el) => live.observe(el));
    root.dataset.revealReady = 'true';

    return () => {
      reveal.disconnect();
      live.disconnect();
    };
  }, []);

  return null;
}
