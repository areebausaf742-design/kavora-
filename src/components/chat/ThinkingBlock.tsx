'use client';
/**
 * The raw chain-of-thought ThinkingBlock.
 *
 * While the model deliberates (`<thought>` tokens streaming in) the block is
 * expanded by default and reveals the transcript in grey monospace text at a
 * smooth, readable pace — the actual tokens, never invented filler — with
 * auto-scroll pinned to the newest thought. The moment the thought phase ends
 * it collapses to a "Thought for N seconds" summary above the clean answer.
 */
import { memo, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

/** Smooth reveal rate; a burst of tokens still reads as a steady stream. */
const REVEAL_CHARS_PER_SEC = 260;
/** Past this backlog the reveal catches up instead of lagging forever. */
const MAX_REVEAL_LAG_CHARS = 480;

/** "4 seconds" / "1 second" / "1 minute 5 seconds" — elapsed thinking time. */
export function formatThoughtDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds} second${totalSeconds === 1 ? '' : 's'}`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const minuteLabel = `${minutes} minute${minutes === 1 ? '' : 's'}`;
  return seconds > 0 ? `${minuteLabel} ${seconds} second${seconds === 1 ? '' : 's'}` : minuteLabel;
}

export const ThinkingBlock = memo(function ThinkingBlock({
  text,
  active,
  durationMs,
  streaming = false,
}: {
  /** Raw thought transcript delivered so far. */
  text: string;
  /** True while `thought_delta` frames are still arriving. */
  active: boolean;
  /** Elapsed thinking time, once measured (`message.thoughtMs`). */
  durationMs?: number;
  /** True while the turn has no answer yet — owns the active-indicator slot. */
  streaming?: boolean;
}) {
  // Expanded by default while thinking; auto-collapsed the moment it ends.
  const [open, setOpen] = useState(active);
  const [revealed, setRevealed] = useState(0);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const followingRef = useRef(true);

  useEffect(() => {
    setOpen(active);
  }, [active]);

  // Paced reveal: real tokens at a smooth speed, with bounded catch-up so the
  // pane always converges on the full transcript.
  useEffect(() => {
    if (revealed >= text.length) return;
    if (typeof requestAnimationFrame !== 'function') {
      setRevealed(text.length);
      return;
    }
    let frame = 0;
    let last = 0;
    const tick = (now: number) => {
      if (!last) last = now;
      const elapsed = Math.min(250, now - last);
      last = now;
      setRevealed((current) => {
        const behind = text.length - current;
        if (behind <= 0) return current;
        const step = Math.max(1, Math.round((REVEAL_CHARS_PER_SEC * elapsed) / 1000));
        return (
          current +
          (behind > MAX_REVEAL_LAG_CHARS
            ? behind - MAX_REVEAL_LAG_CHARS + step
            : Math.min(step, behind))
        );
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    };
  }, [text, revealed]);

  // Fast-forward once the thought phase ends so the summary is truthful.
  useEffect(() => {
    if (!active) setRevealed(text.length);
  }, [active, text.length]);

  // Pin the pane to the newest thought unless the user scrolled up to read.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el || !followingRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [revealed, open]);

  const summary = active ? 'Thinking…' : `Thought for ${formatThoughtDuration(durationMs ?? 0)}`;

  return (
    <section
      className="kv-msg-thought"
      data-open={open ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
      {...(streaming ? { 'data-streaming-indicator': 'true' } : {})}
    >
      <button
        type="button"
        className="kv-msg-thought-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown aria-hidden="true" className="kv-msg-thought-chevron" />
        <span className="kv-msg-thought-summary">{summary}</span>
      </button>
      {open && (
        <div
          ref={bodyRef}
          className="kv-msg-thought-body font-mono text-sm text-gray-500 opacity-80"
          onScroll={(event) => {
            const el = event.currentTarget;
            followingRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
          }}
        >
          {text.slice(0, revealed)}
        </div>
      )}
    </section>
  );
});
