/**
 * Smooth auto-follow for the conversation scroll region.
 *
 * During streaming the view glides toward the bottom with a frame-rate
 * independent exponential ease instead of jumping once per delta. All motion
 * is a single `scrollTop` write per animation frame on the scroll container
 * itself — never `scrollIntoView`, which walks and scrolls every ancestor and
 * forces a full-document layout on every streamed token.
 *
 * The pure helpers here are unit-tested in
 * `tests/message-list-smooth-follow.test.tsx`; MessageList owns the RAF loop
 * and the DOM wiring.
 */

/** Distance (px) at which the glide snaps to the target so the loop ends. */
export const GLIDE_SNAP_PX = 0.5;

/**
 * Time constant (ms) of the exponential ease. ~95% of any gap is closed in
 * three time constants (about one fifth of a second): fast enough to keep up
 * with a live stream, slow enough to read as a glide instead of a jump.
 */
export const GLIDE_TIME_CONSTANT_MS = 65;

/** A user scroll landing this close to the bottom re-locks the follow. */
export const RELOCK_THRESHOLD_PX = 24;

/** A user scroll farther than this from the bottom releases the follow. */
export const RELEASE_THRESHOLD_PX = 120;

/**
 * Distance from the bottom beyond which the "Jump to latest" button is shown.
 * Keeps the control hidden for subtle reading nudges near the tail and clears
 * it immediately as soon as the user returns to the bottom.
 */
export const JUMP_TO_LATEST_REVEAL_PX = 200;

/** Sub-pixel tolerance when matching a scroll event to our own last write. */
export const PROGRAMMATIC_ECHO_TOLERANCE_PX = 2;

export interface ScrollGeometry {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Remaining scrollable distance below the viewport; never negative. */
export function distanceFromBottom(el: ScrollGeometry): number {
  return Math.max(0, el.scrollHeight - el.scrollTop - el.clientHeight);
}

/**
 * One frame of the exponential glide from `current` toward `target`.
 *
 * `next = target - (target - current) * e^(-dt/τ)` — the same curve regardless
 * of frame rate, so 60Hz, 120Hz, and a resumed background tab all produce the
 * same motion. Never overshoots; snaps inside GLIDE_SNAP_PX so the RAF loop
 * terminates instead of chasing sub-pixel remainders forever.
 */
export function glideStep(
  current: number,
  target: number,
  deltaMs: number,
  timeConstantMs: number = GLIDE_TIME_CONSTANT_MS,
): number {
  const distance = target - current;
  if (Math.abs(distance) <= GLIDE_SNAP_PX) return target;
  const decay = Math.exp(-Math.max(0, deltaMs) / Math.max(1, timeConstantMs));
  const next = target - distance * decay;
  return Math.abs(target - next) <= GLIDE_SNAP_PX ? target : next;
}

export type FollowDecision = 'relock' | 'release' | 'keep';

export interface ScrollIntentInput extends ScrollGeometry {
  /** scrollTop observed at the previous scroll event. */
  previousTop: number;
  /** The scrollTop this component last wrote itself, if any. */
  lastProgrammaticTop: number | null;
}

/**
 * Classify a scroll event as user intent or a programmatic echo.
 *
 * - Our own glide writes echo back as scroll events; they must never release
 *   the follow, even mid-glide when the viewport is still far from the bottom.
 * - A user scroll landing at the bottom while moving down re-locks the follow.
 *   Upward motion never re-locks, so a small trackpad tick away from the
 *   bottom is not immediately snapped back.
 * - Between the two thresholds the current state is kept (hysteresis band),
 *   which prevents flicker around the release point.
 */
export function followDecisionForScroll(input: ScrollIntentInput): FollowDecision {
  const distance = distanceFromBottom(input);
  const echo =
    input.lastProgrammaticTop !== null &&
    Math.abs(input.scrollTop - input.lastProgrammaticTop) <= PROGRAMMATIC_ECHO_TOLERANCE_PX;
  const movedDown = input.scrollTop > input.previousTop;
  if (distance <= RELOCK_THRESHOLD_PX && (movedDown || echo)) return 'relock';
  if (!echo && distance >= RELEASE_THRESHOLD_PX) return 'release';
  return 'keep';
}

/** True when the user asked the OS to reduce motion; safe in SSR/tests. */
export function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    );
  } catch {
    return false;
  }
}
