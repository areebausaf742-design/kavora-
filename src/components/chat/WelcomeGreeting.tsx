'use client';

import '@/styles/welcome-greeting.css';
import { memo } from 'react';

const GREETING = 'How are you today?';

/**
 * The complete sentence is present on first render. First-visit motion is a
 * brief, non-blocking entrance owned by CSS; assistive technology and reduced
 * motion never wait for a timer or per-character reveal.
 */
export const WelcomeGreeting = memo(function WelcomeGreeting({ animate }: { animate: boolean }) {
  return (
    <h2
      className="kv-greeting kv-typewriter-greeting"
      aria-label={GREETING}
      data-animated={animate ? 'true' : 'false'}
      data-complete="true"
      data-testid="welcome-greeting"
    >
      <svg viewBox="0 0 160 160" aria-hidden="true" focusable="false" className="kv-home-signal">
        <circle cx="80" cy="80" r="27" />
        <circle cx="80" cy="80" r="49" />
        <circle cx="80" cy="80" r="70" />
        <path d="M80 10V150M10 80H150M31 31l35 35m63-35L93 66m-62 63 35-35m63 35L93 94" />
        <circle className="kv-signal-node-violet" cx="80" cy="10" r="2.5" />
        <circle className="kv-signal-node-cyan" cx="150" cy="80" r="2.5" />
        <circle className="kv-signal-node-violet" cx="80" cy="150" r="2.5" />
      </svg>
      <span className="kv-greeting-text" aria-hidden="true">
        {GREETING}
      </span>
    </h2>
  );
});
