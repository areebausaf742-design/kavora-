import type { ReactNode } from 'react';

function Card({
  title,
  body,
  visual,
  size = 'sm',
}: {
  title: string;
  body: string;
  visual: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}) {
  return (
    <li className={`kl-bento-card is-${size}`} data-reveal>
      <div className="kl-bento-visual" aria-hidden="true">
        {visual}
      </div>
      <h3 className="kl-bento-title">{title}</h3>
      <p className="kl-bento-body">{body}</p>
    </li>
  );
}

export function Capabilities() {
  return (
    <section className="kl-section" aria-labelledby="kl-platform-title">
      <div className="kl-container">
        <header className="kl-section-head" data-reveal>
          <p className="kl-eyebrow">Platform</p>
          <h2 id="kl-platform-title" className="kl-h2">
            The details that make it <span className="kl-serif-accent">dependable.</span>
          </h2>
        </header>

        <ul className="kl-bento">
          <Card
            size="lg"
            title="Streaming answers"
            body="Replies, tool activity, search status and citations stream in as they happen, with stop and retry always within reach."
            visual={
              <div className="kl-b-stream" data-live>
                <i style={{ width: '92%' }} />
                <i style={{ width: '78%' }} />
                <i style={{ width: '86%' }} />
                <i style={{ width: '54%' }} />
              </div>
            }
          />
          <Card
            size="md"
            title="Adaptive model routing"
            body="Pick a tier; the server matches it to a configured provider and model."
            visual={
              <div className="kl-b-route">
                <span>Kavora</span>
                <span className="is-on">Kavora Pro</span>
                <span>Kavora Light</span>
              </div>
            }
          />
          <Card
            size="sm"
            title="Provider fallback"
            body="When a lane is slow or unavailable, Kavora can fail over to the next one."
            visual={
              <div className="kl-b-lanes">
                <span className="is-down">Lane A</span>
                <svg viewBox="0 0 24 12" width="24" height="12" fill="none">
                  <path
                    d="M1 6h20M17 2l4 4-4 4"
                    stroke="currentColor"
                    strokeWidth="1.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                <span className="is-on">Lane B</span>
              </div>
            }
          />
          <Card
            size="sm"
            title="Web Search"
            body="Grounded in live results, with every source listed under the answer."
            visual={
              <div className="kl-b-cites">
                <sup className="kl-cite">1</sup>
                <sup className="kl-cite">2</sup>
                <sup className="kl-cite">3</sup>
              </div>
            }
          />
          <Card
            size="md"
            title="Voice dictation"
            body="Speak and Kavora writes down what you said without rewriting it, in the language you pick."
            visual={
              <div className="kl-b-wave" data-live>
                {Array.from({ length: 24 }, (_, i) => (
                  <i key={i} style={{ animationDelay: `${(i % 8) * -0.14}s` }} />
                ))}
              </div>
            }
          />
          <Card
            size="md"
            title="File attachments"
            body="Up to 12 files a turn: photos, PDFs, Office documents, spreadsheets, code and archives."
            visual={
              <div className="kl-b-files">
                <span>PDF</span>
                <span>DOCX</span>
                <span>XLSX</span>
                <span>PNG</span>
                <span>TS</span>
              </div>
            }
          />
          <Card
            size="sm"
            title="Share links"
            body="A read-only copy of a conversation travels inside the link itself, not on a server."
            visual={<div className="kl-b-link">/share#t=…</div>}
          />
          <Card
            size="sm"
            title="Data controls"
            body="Export your data as JSON, or delete every chat, from Settings."
            visual={
              <div className="kl-b-data">
                <span>Export</span>
                <span className="is-danger">Delete all</span>
              </div>
            }
          />
        </ul>
      </div>
    </section>
  );
}
