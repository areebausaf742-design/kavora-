'use client';
/**
 * The live thinking box.
 *
 * It renders in the same frame Send is pressed (before any network response)
 * and then appends the provider's own reasoning tokens as they arrive. Nothing
 * here is simulated: if the stream never sends a `reasoning` frame, the box
 * disappears and the answer streams on its own.
 *
 * Performance contract:
 * - each delta appends to a ref and schedules ONE requestAnimationFrame; the
 *   committed text is a single state update per frame, so a 500 tok/s stream
 *   costs at most one React render per frame;
 * - the body is pinned to its bottom after every commit, and auto-scroll pauses
 *   when the reader scrolls up more than {@link SCROLL_PAUSE_PX} from the bottom;
 * - the first answer byte collapses the box to "Thought for N s" in 250ms.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { ChevronDown, Sparkles } from 'lucide-react';

/** Distance from the bottom (px) that still counts as "following the stream". */
export const SCROLL_PAUSE_PX = 24;
/** Collapse animation length; mirrors the CSS transition below. */
export const COLLAPSE_MS = 250;

/** "0.8 s" under ten seconds, "12 s" after that — never a fake number. */
export function formatThinkingSeconds(ms: number): string {
  const seconds = Math.max(0, ms) / 1_000;
  if (seconds < 10) return `${seconds.toFixed(1)} s`;
  return `${Math.round(seconds)} s`;
}

/**
 * Append-only reasoning text that commits at most once per animation frame.
 * The returned `flush` settles a pending frame synchronously (used by Stop).
 */
function useFrameBatchedText(onCommit: () => void) {
  const [text, setText] = useState('');
  const pending = useRef('');
  const frame = useRef<number | null>(null);
  const commitRef = useRef(onCommit);
  // Kept current from an effect: writing a ref during render is not allowed.
  useEffect(() => {
    commitRef.current = onCommit;
  }, [onCommit]);

  const cancelFrame = () => {
    if (frame.current === null) return;
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame.current);
    frame.current = null;
  };

  const flush = useCallback(() => {
    cancelFrame();
    if (!pending.current) return;
    const delta = pending.current;
    pending.current = '';
    setText((current) => current + delta);
    commitRef.current();
  }, []);

  const append = useCallback(
    (delta: string) => {
      if (!delta) return;
      pending.current += delta;
      if (frame.current !== null) return;
      if (typeof requestAnimationFrame !== 'function') {
        flush();
        return;
      }
      frame.current = requestAnimationFrame(() => {
        frame.current = null;
        flush();
      });
    },
    [flush],
  );

  useEffect(() => cancelFrame, []);

  return { text, append, flush };
}

export const ThinkingBox = memo(function ThinkingBox({
  /** Reasoning tokens received so far (empty while the box is optimistic). */
  text,
  /** True while the turn is still running. */
  streaming,
  /** True once the answer has started; the box then reports its duration. */
  answered,
  /** Milliseconds spent thinking, measured from Send. */
  elapsedMs,
  /**
   * A reasoning stream really arrived (or the turn started optimistically).
   * When false the box is not rendered at all — no fake thinking.
   */
  visible = true,
}: {
  text: string;
  streaming: boolean;
  answered?: boolean;
  elapsedMs?: number;
  visible?: boolean;
}) {
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const following = useRef(true);
  const [open, setOpen] = useState(true);
  const settled = answered === true;
  const thinking = streaming && !settled;

  const pin = useCallback(() => {
    const el = bodyRef.current;
    if (!el || !following.current) return;
    el.scrollTop = el.scrollHeight;
  }, []);

  const { text: committed, append, flush } = useFrameBatchedText(pin);

  // New deltas from the stream are handed to the frame batcher, not to state.
  const lastSent = useRef('');
  useEffect(() => {
    if (text === lastSent.current) return;
    // The component may be mounted with existing text (re-open); start there.
    const delta = text.startsWith(lastSent.current)
      ? text.slice(lastSent.current.length)
      : text;
    lastSent.current = text;
    if (delta) append(delta);
  }, [text, append]);

  // Reasoner text that landed before the first frame still needs a paint.
  useEffect(() => {
    if (committed.length === 0 && text.length > 0) flush();
  }, [committed, text, flush]);

  // Pin once on mount so an optimistic box is already at its bottom.
  useEffect(() => {
    pin();
  }, [pin]);

  const onScroll = () => {
    const el = bodyRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    following.current = distance <= SCROLL_PAUSE_PX;
  };

  if (!visible) return null;

  const firstAnswer = settled && elapsedMs !== undefined;
  const summary = firstAnswer ? `Thought for ${formatThinkingSeconds(elapsedMs)}` : 'Thinking';
  const empty = committed.trim().length === 0;

  return (
    <section
      className="kv-thinking"
      data-state={settled ? 'done' : 'thinking'}
      aria-live="off"
      aria-label="Model reasoning"
    >
      <button
        type="button"
        className="kv-thinking-header"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Sparkles aria-hidden="true" className="kv-thinking-icon" />
        <span className="kv-thinking-title">{summary}</span>
        {thinking ? <span className="kv-thinking-dot" aria-hidden="true" /> : null}
        <ChevronDown aria-hidden="true" className="kv-thinking-chevron" data-open={open} />
      </button>
      <div
        className="kv-thinking-collapse"
        data-open={open ? 'true' : 'false'}
        style={{ transitionDuration: `${COLLAPSE_MS}ms` }}
      >
        <div ref={bodyRef} className="kv-thinking-body" onScroll={onScroll} data-empty={empty}>
          {empty ? (
            <span className="kv-thinking-wait">Waiting for reasoning…</span>
          ) : (
            committed
          )}
        </div>
      </div>
      {/* Scoped styles live with the component so no shared/global sheet has to
          change: the exact tokens are part of the box's contract. */}
      <style>{`
.kv-thinking { display: flex; flex-direction: column; gap: 6px; margin: 4px 0 10px; max-width: 100%; }
.kv-thinking-header {
  display: inline-flex; align-items: center; gap: 8px; width: fit-content;
  padding: 2px 4px 2px 0; background: none; border: 0; cursor: pointer;
  font-family: inherit; text-align: left;
}
.kv-thinking-icon { width: 16px; height: 16px; flex: none; color: rgba(255, 255, 255, 0.55); }
.kv-thinking-title {
  font-size: 15px; font-weight: 500; line-height: 20px; color: rgba(255, 255, 255, 0.80);
}
.kv-thinking-dot {
  width: 6px; height: 6px; border-radius: 9999px; flex: none;
  background: rgba(255, 255, 255, 0.85);
  animation: kv-thinking-pulse 1.2s ease-in-out infinite;
}
@keyframes kv-thinking-pulse { 0%, 100% { opacity: 0.4; } 50% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) {
  .kv-thinking-dot { animation: none; opacity: 0.8; }
}
.kv-thinking-chevron {
  width: 14px; height: 14px; flex: none; color: rgba(255, 255, 255, 0.45);
  transform: rotate(0deg); transition: transform 250ms cubic-bezier(0.4, 0, 0.2, 1);
}
.kv-thinking-chevron[data-open='true'] { transform: rotate(180deg); }
.kv-thinking-collapse {
  overflow: hidden; max-height: 320px;
  transition-property: max-height, opacity; transition-timing-function: cubic-bezier(0.4, 0, 0.2, 1);
}
.kv-thinking-collapse[data-open='false'] { max-height: 0; opacity: 0; }
.kv-thinking-body {
  font-size: 14px; line-height: 22px; color: rgba(255, 255, 255, 0.58);
  white-space: pre-wrap; overflow-wrap: anywhere;
  border-left: 1px solid rgba(255, 255, 255, 0.10);
  padding-left: 16px; padding-right: 2px;
  max-height: 320px; overflow-y: auto; overscroll-behavior: contain;
  scrollbar-width: none; -ms-overflow-style: none;
  mask-image: linear-gradient(to bottom, transparent 0, #000 24px);
  -webkit-mask-image: linear-gradient(to bottom, transparent 0, #000 24px);
}
.kv-thinking-body::-webkit-scrollbar { width: 0; height: 0; display: none; }
.kv-thinking-wait { color: rgba(255, 255, 255, 0.38); }
`}</style>
    </section>
  );
});
