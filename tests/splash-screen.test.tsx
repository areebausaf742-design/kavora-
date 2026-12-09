import { StrictMode } from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SplashScreen } from '@/components/ui/SplashScreen';
import { SPLASH_SESSION_STORAGE_KEY } from '@/lib/splash-screen';
const STATUS_NAME = 'Loading Kavora';

beforeEach(() => {
  window.sessionStorage.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

describe('SplashScreen', () => {
  it('shows the Kavora wordmark, fades, and unmounts after 1.5 seconds', () => {
    render(<SplashScreen />);

    const splash = screen.getByRole('status', { name: STATUS_NAME });
    expect(splash).toBeInTheDocument();
    expect(screen.getByText('Kavora')).toHaveClass('kavora-splash-wordmark');
    expect(splash).toHaveClass('fixed', 'inset-0', 'z-[9999]', 'opacity-100');
    expect(window.sessionStorage.getItem(SPLASH_SESSION_STORAGE_KEY)).toBe('true');

    act(() => vi.advanceTimersByTime(1_200));
    expect(screen.getByRole('status', { name: STATUS_NAME })).toHaveClass('opacity-0');

    act(() => vi.advanceTimersByTime(299));
    expect(screen.getByRole('status', { name: STATUS_NAME })).toBeInTheDocument();

    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('status', { name: STATUS_NAME })).not.toBeInTheDocument();
  });

  it('skips the splash when this session has already seen it', () => {
    window.sessionStorage.setItem(SPLASH_SESSION_STORAGE_KEY, 'true');

    render(<SplashScreen />);

    expect(screen.queryByRole('status', { name: STATUS_NAME })).not.toBeInTheDocument();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not show again after a remount in the same browser session', () => {
    const firstMount = render(<SplashScreen />);
    expect(screen.getByRole('status', { name: STATUS_NAME })).toBeInTheDocument();

    firstMount.unmount();
    render(<SplashScreen />);

    expect(screen.queryByRole('status', { name: STATUS_NAME })).not.toBeInTheDocument();
  });

  it('keeps the first-load animation when React Strict Mode replays effects', () => {
    render(
      <StrictMode>
        <SplashScreen />
      </StrictMode>,
    );

    expect(screen.getByRole('status', { name: STATUS_NAME })).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1_200));
    expect(screen.getByRole('status', { name: STATUS_NAME })).toHaveClass('opacity-0');
  });
});
