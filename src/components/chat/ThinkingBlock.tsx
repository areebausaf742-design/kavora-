'use client';
/** Streams a brief user-facing approach summary, not private internal reasoning. */
import { memo, useEffect, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';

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
  /** User-facing summary delivered so far (legacy thought_delta payload). */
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
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setOpen(active);
  }, [active]);

  // Scroll immediately after every committed text update, with no animation.
  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [text, open]);

  const summary = active
    ? 'Approach summary…'
    : `Finished thinking · ${formatThoughtDuration(durationMs ?? 0)}`;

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
        >
          {text}
        </div>
      )}
    </section>
  );
});
