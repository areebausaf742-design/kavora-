import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { act, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { viewport } from '@/app/layout';
import { MobileViewportController } from '@/components/layout/MobileViewportController';

/**
 * Agent 6 — mobile / native-shell contracts.
 *
 * Covers the two halves of the mobile viewport story:
 *  1. the static Next.js `viewport` metadata that lets the page paint edge-to-edge and lets the
 *     virtual keyboard resize (instead of overlay) the content box;
 *  2. the runtime visual-viewport controller that publishes keyboard geometry to CSS/JS.
 */

type MockVisualViewport = EventTarget & {
  height: number;
  width: number;
  offsetTop: number;
  offsetLeft: number;
  pageTop: number;
  pageLeft: number;
  scale: number;
};

function setWindowSize(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: height,
  });
}

function installVisualViewport(height: number, offsetTop = 0): MockVisualViewport {
  const visualViewport = new EventTarget() as MockVisualViewport;
  visualViewport.height = height;
  visualViewport.width = 390;
  visualViewport.offsetTop = offsetTop;
  visualViewport.offsetLeft = 0;
  visualViewport.pageTop = 0;
  visualViewport.pageLeft = 0;
  visualViewport.scale = 1;

  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: visualViewport,
  });

  return visualViewport;
}

function removeVisualViewport() {
  Object.defineProperty(window, 'visualViewport', {
    configurable: true,
    writable: true,
    value: undefined,
  });
}

type MatchMediaStubOptions = { coarse?: boolean; narrow?: boolean };

let restoreEnvironment: (() => void) | null = null;

/** jsdom always reports `matches: false`, so emulate a phone's media queries on demand. */
function stubEnvironment({ coarse = false, narrow = false }: MatchMediaStubOptions = {}) {
  const originalMatchMedia = window.matchMedia;
  const originalTouchPoints = Object.getOwnPropertyDescriptor(
    Navigator.prototype,
    'maxTouchPoints',
  );

  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => ({
      media: query,
      matches: query.includes('pointer: coarse')
        ? coarse
        : query.includes('max-width')
          ? narrow
          : false,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }),
  });

  Object.defineProperty(navigator, 'maxTouchPoints', {
    configurable: true,
    get: () => (coarse ? 5 : 0),
  });

  restoreEnvironment = () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    });
    if (originalTouchPoints) {
      Object.defineProperty(Navigator.prototype, 'maxTouchPoints', originalTouchPoints);
    } else {
      // jsdom exposes maxTouchPoints as a prototype getter already; nothing to undo.
      delete (navigator as unknown as { maxTouchPoints?: number }).maxTouchPoints;
    }
    restoreEnvironment = null;
  };
}

const root = () => document.documentElement;
const cssVar = (name: string) => root().style.getPropertyValue(name).trim();

/** Flush the requestAnimationFrame-throttled measurement pass. */
async function nextFrame() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 32));
  });
}

beforeEach(() => {
  setWindowSize(1024, 768);
  removeVisualViewport();
  stubEnvironment();
});

afterEach(() => {
  restoreEnvironment?.();
  removeVisualViewport();
  setWindowSize(1024, 768);
});

describe('Next.js viewport metadata is mobile-native ready', () => {
  it('exports edge-to-edge viewport config with cover fit and resizing interactive widgets', () => {
    expect(viewport).toBeDefined();
    expect(viewport.width).toBe('device-width');
    expect(viewport.initialScale).toBe(1);
    expect(viewport.maximumScale).toBe(5);
    expect(viewport.viewportFit).toBe('cover');
    expect(viewport.interactiveWidget).toBe('resizes-content');
  });

  it('keeps an adaptive theme color for both color schemes and allows pinch zoom', () => {
    const rawThemeColors = Array.isArray(viewport.themeColor)
      ? viewport.themeColor
      : [viewport.themeColor];
    const themeColors = rawThemeColors
      .filter((entry): entry is NonNullable<typeof entry> => entry !== null && entry !== undefined)
      .map((entry) =>
        typeof entry === 'string'
          ? { color: entry, media: undefined as string | undefined }
          : entry,
      );

    expect(themeColors).toHaveLength(2);
    expect(themeColors.some((entry) => entry.media?.includes('dark'))).toBe(true);
    expect(themeColors.some((entry) => entry.media?.includes('light'))).toBe(true);
    expect(
      themeColors.every((entry) => typeof entry.color === 'string' && entry.color.length > 0),
    ).toBe(true);

    // Pinch zoom must stay available for accessibility (Apple/WCAG guidance).
    expect(viewport.userScalable).not.toBe(false);
    expect((viewport.maximumScale ?? 1) >= 2).toBe(true);
  });

  it('mounts the visual-viewport controller from the root layout', () => {
    const layoutSource = readFileSync(path.resolve(process.cwd(), 'src/app/layout.tsx'), 'utf8');

    expect(layoutSource).toContain('MobileViewportController');
    expect(layoutSource).toMatch(/<MobileViewportController\s*\/>/);
    // The controller must stay inside <body>, next to the existing providers.
    expect(layoutSource.indexOf('<MobileViewportController')).toBeGreaterThan(
      layoutSource.indexOf('<body>'),
    );
    expect(layoutSource.indexOf('<MobileViewportController')).toBeLessThan(
      layoutSource.indexOf('<ThemeProvider'),
    );
    // `viewport` must be a real export (not inlined in metadata) for Next to emit the meta tag.
    expect(layoutSource).toMatch(/export\s+const\s+viewport\s*:\s*Viewport/);
  });
});

describe('MobileViewportController publishes visual viewport geometry', () => {
  it('renders nothing and no-ops without a window/visualViewport (SSR-safe)', () => {
    const { container, unmount } = render(createElement(MobileViewportController));
    expect(container).toBeEmptyDOMElement();
    unmount();
  });

  it('tracks visual viewport height, keyboard offset and data attributes on mobile screens', async () => {
    setWindowSize(390, 844);
    const visualViewport = installVisualViewport(844);

    render(createElement(MobileViewportController));

    // First paint is applied synchronously on mount (no flash of wrong geometry).
    expect(cssVar('--kavora-vvh')).toBe('844px');
    expect(cssVar('--kavora-keyboard-offset')).toBe('0px');
    expect(root().dataset.mobileViewport).toBe('true');
    expect(root().dataset.keyboardOpen).toBe('false');

    // iOS Safari: the keyboard shrinks the visual viewport but not the layout viewport.
    visualViewport.height = 500;
    visualViewport.dispatchEvent(new Event('resize'));
    await nextFrame();

    expect(cssVar('--kavora-vvh')).toBe('500px');
    expect(cssVar('--kavora-keyboard-offset')).toBe('344px');
    expect(root().dataset.keyboardOpen).toBe('true');

    // Keyboard dismissed again.
    visualViewport.height = 844;
    visualViewport.dispatchEvent(new Event('resize'));
    await nextFrame();

    expect(cssVar('--kavora-vvh')).toBe('844px');
    expect(cssVar('--kavora-keyboard-offset')).toBe('0px');
    expect(root().dataset.keyboardOpen).toBe('false');
  });

  it('accounts for an upward visual viewport offset when computing the keyboard height', async () => {
    setWindowSize(390, 844);
    const visualViewport = installVisualViewport(844);

    render(createElement(MobileViewportController));

    // Android/iOS can scroll the visual viewport up instead of resizing the layout viewport.
    visualViewport.height = 600;
    visualViewport.offsetTop = 244;
    visualViewport.dispatchEvent(new Event('scroll'));
    await nextFrame();

    expect(cssVar('--kavora-vvh')).toBe('600px');
    expect(cssVar('--kavora-keyboard-offset')).toBe('0px');
  });

  it('handles interactive-widget resizes-content behaviour (layout + visual viewport shrink together)', async () => {
    setWindowSize(390, 844);
    const visualViewport = installVisualViewport(844);

    render(createElement(MobileViewportController));

    // Keyboard opens and the layout viewport resizes as well: nothing is obscured.
    setWindowSize(390, 500);
    visualViewport.height = 500;
    window.dispatchEvent(new Event('resize'));
    await nextFrame();

    expect(cssVar('--kavora-vvh')).toBe('500px');
    expect(cssVar('--kavora-keyboard-offset')).toBe('0px');
    expect(root().dataset.keyboardOpen).toBe('false');
    expect(root().dataset.mobileViewport).toBe('true');
  });

  it('flags desktop widths as non-mobile and enables orientation/touch hints', async () => {
    setWindowSize(1440, 900);
    installVisualViewport(900);

    const { unmount } = render(createElement(MobileViewportController));
    expect(root().dataset.mobileViewport).toBe('false');
    expect(root().dataset.mobileOrientation).toBe('landscape');
    expect(root().dataset.touchDevice).toBe('false');

    unmount();
    restoreEnvironment?.();

    // Landscape phone: wider than tall, so it must be detected as a touch device instead.
    stubEnvironment({ coarse: true });
    setWindowSize(844, 390);
    installVisualViewport(390);
    render(createElement(MobileViewportController));

    expect(root().dataset.mobileViewport).toBe('true');
    expect(root().dataset.mobileOrientation).toBe('landscape');
    expect(cssVar('--kavora-vvh')).toBe('390px');
  });

  it('throttles measurement through requestAnimationFrame', async () => {
    setWindowSize(390, 844);
    const visualViewport = installVisualViewport(844);

    render(createElement(MobileViewportController));

    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    // A storm of resize/scroll events in one tick must schedule a single frame.
    visualViewport.height = 700;
    visualViewport.dispatchEvent(new Event('resize'));
    visualViewport.dispatchEvent(new Event('scroll'));
    visualViewport.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));

    expect(rafSpy).toHaveBeenCalledTimes(1);
    // Work is deferred, not applied inline.
    expect(cssVar('--kavora-vvh')).toBe('844px');

    await waitFor(() => expect(cssVar('--kavora-vvh')).toBe('700px'));
    rafSpy.mockRestore();
  });

  it('removes every listener and resets the custom properties on unmount', async () => {
    setWindowSize(390, 844);
    const visualViewport = installVisualViewport(844);

    const { unmount } = render(createElement(MobileViewportController));
    expect(cssVar('--kavora-vvh')).toBe('844px');

    unmount();

    expect(cssVar('--kavora-vvh')).toBe('');
    expect(cssVar('--kavora-keyboard-offset')).toBe('');
    expect(root().dataset.mobileViewport).toBeUndefined();
    expect(root().dataset.keyboardOpen).toBeUndefined();

    // Detached listeners must not write anything back after unmount.
    visualViewport.height = 400;
    visualViewport.dispatchEvent(new Event('resize'));
    window.dispatchEvent(new Event('resize'));
    await nextFrame();

    expect(cssVar('--kavora-vvh')).toBe('');
    expect(cssVar('--kavora-keyboard-offset')).toBe('');
  });
});
