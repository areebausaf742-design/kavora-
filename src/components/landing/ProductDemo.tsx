'use client';

import { useEffect, useRef, useState } from 'react';

/**
 * Simulated product walkthrough, built from HTML/CSS/SVG and clearly labelled
 * as a demonstration. It mirrors the real workspace's pieces: the Thought
 * Process panel (ThinkingBlock), "Searching the web" with source chips
 * (WebSearch), a streamed answer with citation markers, and the composer's
 * model, Think and Search controls.
 *
 * The sequence runs only while the window is on screen and loops after a
 * pause. With reduced motion, the finished state is shown immediately.
 */

type Token = string | { cite: number };

const QUESTION = 'Should I use server-sent events or WebSockets to stream AI responses?';

const STEPS = [
  'Separate one-way streaming from two-way messaging',
  'Check reconnection behaviour in the browser',
  'Weigh proxy and infrastructure constraints',
];

const SOURCES = [
  { n: 1, domain: 'developer.mozilla.org', title: 'Using server-sent events' },
  { n: 2, domain: 'html.spec.whatwg.org', title: 'HTML Standard: Server-sent events' },
  { n: 3, domain: 'rfc-editor.org', title: 'RFC 6455: The WebSocket Protocol' },
];

function tokenize(text: string): Token[] {
  return text.split(/(\[\d\])/).flatMap((part): Token[] => {
    const match = part.match(/^\[(\d)\]$/);
    if (match) return [{ cite: Number(match[1]) }];
    return part.split(/(?<=\s)/).filter(Boolean);
  });
}

const PARAGRAPHS: Token[][] = [
  tokenize(
    'For streaming a model’s answer to the browser, server-sent events are usually the simpler fit. The response flows one way, from server to client, over ordinary HTTP [1]. The browser’s EventSource reconnects on its own and can resume from the last event ID [2].',
  ),
  tokenize(
    'Choose WebSockets when the client also needs to push frequent messages over the same connection, such as live collaboration or voice [3].',
  ),
];
const TOTAL_TOKENS = PARAGRAPHS.reduce((sum, p) => sum + p.length, 0);
/** Token index each paragraph starts at. */
const PARA_START = PARAGRAPHS.map((_, i) =>
  PARAGRAPHS.slice(0, i).reduce((sum, p) => sum + p.length, 0),
);

// stage: 0 idle · 1 question · 2 thinking · 3 searching · 4 streaming · 5 done
const FINAL = { stage: 5, step: STEPS.length, sources: SOURCES.length, tokens: TOTAL_TOKENS };

export function ProductDemo() {
  const hostRef = useRef<HTMLDivElement>(null);
  const [state, setState] = useState(FINAL);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    // Reduced motion: keep the finished state that was rendered initially.
    if (media.matches) return;

    let timers: number[] = [];
    let running = false;
    const clear = () => {
      timers.forEach((t) => window.clearTimeout(t));
      timers = [];
    };
    const at = (ms: number, fn: () => void) => timers.push(window.setTimeout(fn, ms));

    const run = () => {
      clear();
      let t = 0;
      setState({ stage: 0, step: 0, sources: 0, tokens: 0 });
      at((t += 500), () => setState((s) => ({ ...s, stage: 1 })));
      at((t += 900), () => setState((s) => ({ ...s, stage: 2 })));
      STEPS.forEach((_, i) => at((t += 750), () => setState((s) => ({ ...s, step: i + 1 }))));
      at((t += 600), () => setState((s) => ({ ...s, stage: 3 })));
      SOURCES.forEach((_, i) => at((t += 420), () => setState((s) => ({ ...s, sources: i + 1 }))));
      at((t += 500), () => setState((s) => ({ ...s, stage: 4 })));
      for (let i = 1; i <= TOTAL_TOKENS; i++) {
        at((t += 38), () => setState((s) => ({ ...s, tokens: i })));
      }
      at((t += 200), () => setState((s) => ({ ...s, stage: 5 })));
      at((t += 6500), run);
    };

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting && !running) {
          running = true;
          run();
        } else if (!entry?.isIntersecting && running) {
          running = false;
          clear();
          setState(FINAL);
        }
      },
      { threshold: 0.25 },
    );
    io.observe(host);
    return () => {
      clear();
      io.disconnect();
    };
  }, []);

  const { stage, step, sources, tokens } = state;

  return (
    <div className="kl-window" ref={hostRef}>
      <div className="kl-window-bar">
        <span className="kl-dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="kl-window-title">Kavora</span>
        <span className="kl-badge">Demonstration</span>
      </div>

      <div className="kl-window-body">
        <aside className="kl-side" aria-hidden="true">
          <span className="kl-side-new">
            <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
              <path
                d="M8 3.5v9M3.5 8h9"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
              />
            </svg>
            New chat
          </span>
          <span className="kl-side-label">Today</span>
          <span className="kl-side-item is-active">Streaming transport</span>
          <span className="kl-side-item">Consensus explainer</span>
          <span className="kl-side-item">Q3 roadmap draft</span>
          <span className="kl-side-label">Earlier</span>
          <span className="kl-side-item">Postgres index review</span>
          <span className="kl-side-item">Learning plan: Rust</span>
        </aside>

        <div
          className="kl-thread"
          role="img"
          aria-label="Demonstration of a Kavora conversation: a question about streaming transports, a visible thought process, web sources, and a cited answer."
        >
          <div className="kl-thread-scroll" aria-hidden="true">
            <div className="kl-msg-user" data-on={stage >= 1 ? 'true' : 'false'}>
              {QUESTION}
            </div>

            <div className="kl-think" data-on={stage >= 2 ? 'true' : 'false'}>
              <div className="kl-think-head">
                <span className={stage === 2 ? 'kl-pulse' : 'kl-pulse is-still'} />
                <span>{stage <= 2 ? 'Thinking Process' : 'Thought Process'}</span>
                <span className="kl-think-time">{stage <= 2 ? 'Thinking…' : '4s'}</span>
              </div>
              <ol className="kl-think-steps">
                {STEPS.map((text, i) => (
                  <li key={text} data-on={step > i ? 'true' : 'false'}>
                    {text}
                  </li>
                ))}
              </ol>
            </div>

            <div className="kl-search" data-on={stage >= 3 ? 'true' : 'false'}>
              <div className="kl-search-head">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
                  <circle cx="7" cy="7" r="4.25" stroke="currentColor" strokeWidth="1.4" />
                  <path
                    d="m10.25 10.25 3 3"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                  />
                </svg>
                {stage === 3 ? 'Searching the web' : `${SOURCES.length} sources`}
              </div>
              <div className="kl-sources">
                {SOURCES.map((s, i) => (
                  <span key={s.n} className="kl-source" data-on={sources > i ? 'true' : 'false'}>
                    <span className="kl-source-n">{s.n}</span>
                    <span className="kl-source-text">
                      <b>{s.title}</b>
                      <em>{s.domain}</em>
                    </span>
                  </span>
                ))}
              </div>
            </div>

            <div className="kl-answer" data-on={stage >= 4 ? 'true' : 'false'}>
              {PARAGRAPHS.map((para, pi) => {
                const start = PARA_START[pi] ?? 0;
                const visible = para.slice(0, Math.max(0, tokens - start));
                if (visible.length === 0) return null;
                return (
                  <p key={pi}>
                    {visible.map((token, ti) =>
                      typeof token === 'string' ? (
                        <span key={ti}>{token}</span>
                      ) : (
                        <sup key={ti} className="kl-cite">
                          {token.cite}
                        </sup>
                      ),
                    )}
                    {stage === 4 && tokens > start && tokens <= start + para.length ? (
                      <span className="kl-stream-caret" />
                    ) : null}
                  </p>
                );
              })}
            </div>
          </div>

          <div className="kl-window-composer" aria-hidden="true">
            <span className="kl-window-input">Ask a follow-up…</span>
            <span className="kl-window-controls">
              <span className="kl-chip is-on">Think</span>
              <span className="kl-chip is-on">Search</span>
              <span className="kl-model">Kavora Pro</span>
              <span className="kl-send kl-send-sm">
                <svg viewBox="0 0 16 16" width="13" height="13" fill="none">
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
          </div>
        </div>
      </div>
    </div>
  );
}
