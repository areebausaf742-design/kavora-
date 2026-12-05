'use client';

import { useEffect, useState } from 'react';

const GREETING = 'How are you today?';
const TYPE_DELAY = 52;
const START_DELAY = 260;

function prefersReducedMotion() {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function TypedGreeting() {
  const [visibleCharacters, setVisibleCharacters] = useState(() =>
    prefersReducedMotion() ? GREETING.length : 0,
  );

  useEffect(() => {
    if (prefersReducedMotion()) {
      setVisibleCharacters(GREETING.length);
      return;
    }

    let interval: ReturnType<typeof setInterval> | undefined;
    const start = window.setTimeout(() => {
      interval = setInterval(() => {
        setVisibleCharacters((current) => {
          if (current >= GREETING.length) {
            if (interval) clearInterval(interval);
            return current;
          }
          return current + 1;
        });
      }, TYPE_DELAY);
    }, START_DELAY);

    return () => {
      window.clearTimeout(start);
      if (interval) clearInterval(interval);
    };
  }, []);

  return (
    <span className="kv-typed-greeting" aria-label={GREETING}>
      <span aria-hidden="true">{GREETING.slice(0, visibleCharacters)}</span>
      <span className="kv-typing-cursor" aria-hidden="true" />
    </span>
  );
}
