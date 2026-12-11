'use client';

import '@/styles/welcome-greeting.css';
import { Fragment, memo } from 'react';

const GREETING = 'How can I help you today?';

export const WelcomeGreeting = memo(function WelcomeGreeting({ animate }: { animate: boolean }) {
  const words = GREETING.split(' ');
  return (
    <h2
      className="kv-greeting kv-typewriter-greeting"
      aria-label={GREETING}
      data-animated={animate ? 'true' : 'false'}
      data-testid="welcome-greeting"
    >
      {words.map((word, index) => (
        <Fragment key={word}>
          <span
            className="kv-greeting-word"
            aria-hidden="true"
            style={{ animationDelay: `${index * 60}ms` }}
          >
            {word}
          </span>
          {index < words.length - 1 ? ' ' : null}
        </Fragment>
      ))}
    </h2>
  );
});
