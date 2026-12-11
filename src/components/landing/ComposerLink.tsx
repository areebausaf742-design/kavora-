'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';

import { CHAT_HREF } from './content';

const IDEAS = [
  'Compare SSE and WebSockets for streaming AI responses…',
  'Map the evidence on a research question, with sources…',
  'Find why this React effect runs twice…',
  'Draft a roadmap for a two-person team…',
];

/**
 * A composer-shaped entry point into the workspace.
 *
 * It mirrors the real composer's controls (Think, Search, Deep Research) but
 * is a single link: clicking anywhere opens `/chat`. Nothing is typed or sent
 * on the visitor's behalf. The placeholder rotates through example ideas only
 * when motion is allowed and the element is on screen.
 */
export function ComposerLink({ label = 'Open Kavora and ask anything' }: { label?: string }) {
  const [ideaIndex, setIdeaIndex] = useState(0);
  const [hostEl, setHostEl] = useState<HTMLAnchorElement | null>(null);

  useEffect(() => {
    if (!hostEl) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let timer: number | undefined;
    const start = () => {
      if (timer === undefined) {
        timer = window.setInterval(() => setIdeaIndex((i) => (i + 1) % IDEAS.length), 3600);
      }
    };
    const stop = () => {
      if (timer !== undefined) window.clearInterval(timer);
      timer = undefined;
    };
    const io = new IntersectionObserver(([entry]) => (entry?.isIntersecting ? start() : stop()));
    io.observe(hostEl);
    return () => {
      stop();
      io.disconnect();
    };
  }, [hostEl]);

  return (
    <Link href={CHAT_HREF} className="kl-composer" aria-label={label} ref={setHostEl}>
      <span className="kl-composer-field" aria-hidden="true">
        <span key={ideaIndex} className="kl-composer-idea">
          {IDEAS[ideaIndex]}
        </span>
        <span className="kl-caret" />
      </span>
      <span className="kl-composer-bar" aria-hidden="true">
        <span className="kl-composer-tools">
          <span className="kl-tool">
            <svg viewBox="0 0 16 16" width="14" height="14" fill="none">
              <path
                d="M8 3.5v9M3.5 8h9"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <span className="kl-chip">Think</span>
          <span className="kl-chip">Search</span>
          <span className="kl-chip kl-chip-hide-sm">Deep Research</span>
        </span>
        <span className="kl-send">
          <svg viewBox="0 0 16 16" width="15" height="15" fill="none">
            <path
              d="M8 12.5v-9M4 7.5l4-4 4 4"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </span>
      </span>
    </Link>
  );
}
