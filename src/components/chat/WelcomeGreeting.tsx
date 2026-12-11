'use client';

import '@/styles/welcome-greeting.css';
import { memo, useEffect, useRef, useState } from 'react';

const GREETING = 'How are you today?';
const GREETING_CHARACTERS = Array.from(GREETING);
const TYPE_DELAY_MS = 42;
const START_DELAY_MS = 180;

export const WelcomeGreeting = memo(function WelcomeGreeting({ animate }: { animate: boolean }) {
  const [visibleCharacters, setVisibleCharacters] = useState(
    animate ? 0 : GREETING_CHARACTERS.length,
  );
  const startedRef = useRef(false);

  useEffect(() => {
    if (!animate || startedRef.current) {
      setVisibleCharacters(GREETING_CHARACTERS.length);
      return;
    }

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) {
      startedRef.current = true;
      setVisibleCharacters(GREETING_CHARACTERS.length);
      return;
    }

    startedRef.current = true;
    let intervalId: ReturnType<typeof setInterval> | undefined;
    const startId = window.setTimeout(() => {
      intervalId = setInterval(() => {
        setVisibleCharacters((current) => {
          if (current >= GREETING_CHARACTERS.length) {
            if (intervalId) clearInterval(intervalId);
            return GREETING_CHARACTERS.length;
          }
          return current + 1;
        });
      }, TYPE_DELAY_MS);
    }, START_DELAY_MS);

    return () => {
      window.clearTimeout(startId);
      if (intervalId) clearInterval(intervalId);
    };
  }, [animate]);

  const complete = visibleCharacters >= GREETING_CHARACTERS.length;

  return (
    <h2
      className="kv-greeting kv-typewriter-greeting"
      aria-label={GREETING}
      data-animated={animate ? 'true' : 'false'}
      data-complete={complete ? 'true' : 'false'}
      data-testid="welcome-greeting"
    >
      <span className="kv-greeting-letters" aria-hidden="true">
        {GREETING_CHARACTERS.slice(0, visibleCharacters).map((character, index) =>
          character === ' ' ? (
            ' '
          ) : (
            <span className="kv-greeting-letter" key={`${index}-${character}`}>
              {character}
            </span>
          ),
        )}
      </span>
      {/* No static caret once the greeting has finished typing (P2.4). */}
      {!complete && <span className="kv-typewriter-cursor" aria-hidden="true" />}
    </h2>
  );
});
