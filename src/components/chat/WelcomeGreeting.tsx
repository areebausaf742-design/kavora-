'use client';

import '@/styles/welcome-greeting.css';
import { memo } from 'react';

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
        <span className="kv-greeting-word" key={word} style={{ animationDelay: `${index * 60}ms` }}>
          {word}{index < words.length - 1 ? ' ' : ''}
        </span>
      ))}
    </h2>
  );
});
