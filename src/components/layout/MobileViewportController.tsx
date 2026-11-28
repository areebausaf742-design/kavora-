'use client';

import { useEffect } from 'react';

/**
 * CSS custom properties written to `<html>` by this controller.
 *
 * - `--kavora-vvh`             exact visual viewport height (px). Fixes iOS Safari / Android
 *                              Chrome layouts that use `100vh` and end up taller than the visible
 *                              area once the virtual keyboard is on screen.
 * - `--kavora-keyboard-offset` height of the virtual keyboard in pixels (zero while the keyboard is closed), so
 *                              bottom-anchored chrome (chatbar, composer, toasts) can lift itself.
 */
const VVH_PROPERTY = '--kavora-vvh';
const KEYBOARD_OFFSET_PROPERTY = '--kavora-keyboard-offset';

/** Width below which we treat the browser as a mobile viewport. */
const MOBILE_MAX_WIDTH = 767;
/** Upper bound for the coarse-pointer heuristic (phones + small tablets). */
const TOUCH_MAX_WIDTH = 1024;
/** A viewport shrink smaller than this is browser chrome (URL bar), not a keyboard. */
const KEYBOARD_OPEN_THRESHOLD = 60;

function matchMediaSafe(query: string): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null;
  try {
    return window.matchMedia(query);
  } catch {
    return null;
  }
}

function isTouchDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  // `'ontouchstart' in window` is unreliable (true in every jsdom/browser with the event
  // handler attribute exposed), so rely on the hardware capability counters instead.
  return (navigator.maxTouchPoints ?? 0) > 0;
}

function isMobileViewport(): boolean {
  if (typeof window === 'undefined') return false;

  const width = window.innerWidth || document.documentElement.clientWidth || 0;
  const height = window.innerHeight || document.documentElement.clientHeight || 0;
  const narrow =
    (matchMediaSafe(`(max-width: ${MOBILE_MAX_WIDTH}px)`)?.matches ?? false) ||
    width <= MOBILE_MAX_WIDTH;

  if (narrow) return true;

  // Landscape phones (e.g. 844x390) are wider than the portrait breakpoint, so fall back to
  // "touch-first device with a phone-sized short side". Requiring a coarse pointer keeps
  // touch-screen laptops on the desktop layout.
  const shortSide = Math.min(width, height);
  const coarse = matchMediaSafe('(pointer: coarse)')?.matches ?? false;
  return coarse && isTouchDevice() && shortSide <= TOUCH_MAX_WIDTH;
}

type ViewportMetrics = {
  height: number;
  layoutHeight: number;
  keyboardOffset: number;
  mobile: boolean;
  touch: boolean;
  orientation: 'portrait' | 'landscape';
};

function readMetrics(): ViewportMetrics {
  const layoutHeight = window.innerHeight || document.documentElement.clientHeight || 0;
  const visualViewport = window.visualViewport;
  const height = visualViewport?.height ?? layoutHeight;
  const offsetTop = visualViewport?.offsetTop ?? 0;

  // Either the visual viewport got shorter (keyboard overlays the page on iOS) or it got
  // pushed up. Both reduce the usable area, and the difference is exactly what the keyboard
  // is covering.
  const keyboardOffset = Math.max(0, Math.round(layoutHeight - height - offsetTop));
  const mobile = isMobileViewport();

  return {
    // Guard against non-finite values on exotic browsers/emulators.
    height: Number.isFinite(height) && height > 0 ? Math.round(height) : Math.round(layoutHeight),
    layoutHeight: Math.round(layoutHeight),
    keyboardOffset: Number.isFinite(keyboardOffset) ? keyboardOffset : 0,
    mobile,
    touch: isTouchDevice(),
    orientation: layoutHeight >= (window.innerWidth || 0) ? 'portrait' : 'landscape',
  };
}

function applyMetrics(metrics: ViewportMetrics): void {
  const root = document.documentElement;
  const { height, keyboardOffset, mobile, touch, layoutHeight } = metrics;
  const keyboardOpen = keyboardOffset >= KEYBOARD_OPEN_THRESHOLD;

  root.style.setProperty(VVH_PROPERTY, `${height}px`);
  root.style.setProperty(KEYBOARD_OFFSET_PROPERTY, `${keyboardOffset}px`);

  root.dataset.mobileViewport = mobile ? 'true' : 'false';
  root.dataset.keyboardOpen = keyboardOpen ? 'true' : 'false';
  root.dataset.touchDevice = touch ? 'true' : 'false';
  root.dataset.mobileOrientation =
    layoutHeight >= (window.innerWidth || 0) ? 'portrait' : 'landscape';
}

function resetMetrics(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.removeProperty(VVH_PROPERTY);
  root.style.removeProperty(KEYBOARD_OFFSET_PROPERTY);
  delete root.dataset.mobileViewport;
  delete root.dataset.keyboardOpen;
  delete root.dataset.touchDevice;
  delete root.dataset.mobileOrientation;
}

/**
 * Keeps `<html>` in sync with the *visual* viewport so the app can behave like a native
 * iOS/Android shell:
 *
 * - exposes `--kavora-vvh` / `--kavora-keyboard-offset` for layout math,
 * - exposes `data-mobile-viewport`, `data-keyboard-open`, `data-touch-device` and
 *   `data-mobile-orientation` for CSS/JS adaptations,
 * - throttles all measurement work through `requestAnimationFrame` so scroll/resize storms
 *   never force layout thrashing while the user scrolls a chat thread.
 *
 * Renders nothing and no-ops during SSR / prerendering.
 */
export function MobileViewportController() {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    let frame: number | null = null;
    let disposed = false;

    const run = () => {
      frame = null;
      if (disposed) return;
      applyMetrics(readMetrics());
    };

    const schedule = () => {
      if (disposed || frame !== null) return;
      if (typeof window.requestAnimationFrame === 'function') {
        frame = window.requestAnimationFrame(run);
      } else {
        frame = window.setTimeout(run, 16);
      }
    };

    const cancelPending = () => {
      if (frame === null) return;
      if (typeof window.cancelAnimationFrame === 'function') {
        window.cancelAnimationFrame(frame);
      } else {
        window.clearTimeout(frame);
      }
      frame = null;
    };

    // Paint the first frame synchronously so there is no flash of the wrong geometry.
    applyMetrics(readMetrics());

    const visualViewport = window.visualViewport;
    const mobileMedia = matchMediaSafe(`(max-width: ${MOBILE_MAX_WIDTH}px)`);

    visualViewport?.addEventListener('resize', schedule);
    visualViewport?.addEventListener('scroll', schedule);
    window.addEventListener('resize', schedule);
    window.addEventListener('orientationchange', schedule);
    // `matchMedia#addEventListener` is unavailable in older iOS Safari (pre-14).
    if (mobileMedia) {
      if (typeof mobileMedia.addEventListener === 'function') {
        mobileMedia.addEventListener('change', schedule);
      } else {
        (mobileMedia as unknown as { addListener?: (cb: () => void) => void }).addListener?.(
          schedule,
        );
      }
    }

    return () => {
      disposed = true;
      cancelPending();
      visualViewport?.removeEventListener('resize', schedule);
      visualViewport?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      window.removeEventListener('orientationchange', schedule);
      if (mobileMedia) {
        if (typeof mobileMedia.removeEventListener === 'function') {
          mobileMedia.removeEventListener('change', schedule);
        } else {
          (
            mobileMedia as unknown as { removeListener?: (cb: () => void) => void }
          ).removeListener?.(schedule);
        }
      }
      resetMetrics();
    };
  }, []);

  return null;
}

export default MobileViewportController;
