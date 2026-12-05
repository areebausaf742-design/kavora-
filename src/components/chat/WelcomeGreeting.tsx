'use client';

import '@/styles/welcome-greeting.css';
import { memo, useEffect, useRef, useState } from 'react';
import { KavoraPillarRail } from '@/features/pillars/KavoraPillarRail';
import { KAVORA_POSITIONING } from '@/features/pillars/pillar-registry';

const GREETING = 'How are you today?';
const TYPE_DELAY_MS = 42;
const START_DELAY_MS = 180;

export const WelcomeGreeting = memo(function WelcomeGreeting({ animate }: { animate: boolean }) {
  const [visibleCharacters, setVisibleCharacters] = useState(animate ? 0 : GREETING.length);
  const startedRef = useRef(false);

  useEffect(() => {
    if (!animate || startedRef.current) {
      setVisibleCharacters(GREETING.length);
      return;
    }

    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reducedMotion) {
      startedRef.current = true;
      setVisibleCharacters(GREETING.length);
      return;
    }

    startedRef.current = true;
    let intervalId: ReturnType<typeof setInterval> | undefined;
    const startId = window.setTimeout(() => {
      intervalId = setInterval(() => {
        setVisibleCharacters((current) => {
          if (current >= GREETING.length) {
            if (intervalId) clearInterval(intervalId);
            return GREETING.length;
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

  const complete = visibleCharacters >= GREETING.length;

  return (
    <section className="w-full text-center" aria-label="Kavora welcome">
      <h2
        className="kv-greeting kv-typewriter-greeting"
        aria-label={GREETING}
        data-complete={complete ? 'true' : 'false'}
        data-testid="welcome-greeting"
      >
        <span aria-hidden="true">{GREETING.slice(0, visibleCharacters)}</span>
        <span className="kv-typewriter-cursor" aria-hidden="true" />
      </h2>
      <p className="mx-auto mt-3 max-w-2xl text-sm text-[var(--text-muted)]">
        {KAVORA_POSITIONING}
      </p>
      <KavoraPillarRail />
    </section>
  );
});
