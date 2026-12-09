'use client';

import { useEffect, useRef, useState } from 'react';
import { SPLASH_SESSION_STORAGE_KEY } from '@/lib/splash-screen';
const SPLASH_FADE_START_MS = 1_200;
const SPLASH_TOTAL_DURATION_MS = 1_500;

export function SplashScreen() {
  const [isVisible, setIsVisible] = useState(true);
  const [isFadingOut, setIsFadingOut] = useState(false);
  const shouldShowThisSessionRef = useRef<boolean | null>(null);

  useEffect(() => {
    // Keep this decision across React Strict Mode's development-only effect
    // replay. Otherwise the replay would see the key just written below and
    // dismiss the splash before its animation can run.
    if (shouldShowThisSessionRef.current === null) {
      try {
        const hasAlreadyShown =
          window.sessionStorage.getItem(SPLASH_SESSION_STORAGE_KEY) === 'true';
        shouldShowThisSessionRef.current = !hasAlreadyShown;

        if (!hasAlreadyShown) {
          window.sessionStorage.setItem(SPLASH_SESSION_STORAGE_KEY, 'true');
        }
      } catch {
        // Storage can be unavailable in restricted browser contexts. The
        // splash still works for this mount, even if it cannot persist state.
        shouldShowThisSessionRef.current = true;
      }
    }

    if (!shouldShowThisSessionRef.current) {
      setIsVisible(false);
      return;
    }

    const fadeTimeout = window.setTimeout(() => setIsFadingOut(true), SPLASH_FADE_START_MS);
    const unmountTimeout = window.setTimeout(() => setIsVisible(false), SPLASH_TOTAL_DURATION_MS);

    return () => {
      window.clearTimeout(fadeTimeout);
      window.clearTimeout(unmountTimeout);
    };
  }, []);

  if (!isVisible) return null;

  return (
    <div
      aria-label="Loading Kavora"
      aria-live="polite"
      className={`kavora-splash-screen fixed inset-0 z-[9999] grid place-items-center bg-background text-foreground transition-opacity duration-300 ease-out motion-reduce:transition-none ${isFadingOut ? 'pointer-events-none opacity-0' : 'opacity-100'}`}
      role="status"
    >
      <span className="kavora-splash-wordmark font-heading text-5xl font-bold leading-none tracking-tighter sm:text-6xl">
        Kavora
      </span>
    </div>
  );
}
