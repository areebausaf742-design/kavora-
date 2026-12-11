import Link from 'next/link';
import type { ReactNode } from 'react';

import { ProviderMark, type ProviderKey } from '@/components/plugins/ProviderMark';

import { CHAT_HREF } from './content';
import { ArrowIcon, KavoraMark } from './KavoraMark';

function FeatureRow({
  id,
  index,
  kicker,
  title,
  body,
  points,
  visual,
  flip,
}: {
  id: string;
  index: string;
  kicker: string;
  title: ReactNode;
  body: string;
  points: string[];
  visual: ReactNode;
  flip?: boolean;
}) {
  return (
    <article className={flip ? 'kl-feature is-flipped' : 'kl-feature'} aria-labelledby={id}>
      <div className="kl-feature-copy" data-reveal>
        <p className="kl-kicker">
          <span className="kl-kicker-n">{index}</span>
          {kicker}
        </p>
        <h3 id={id} className="kl-h3">
          {title}
        </h3>
        <p className="kl-body">{body}</p>
        <ul className="kl-points">
          {points.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
        <Link href={CHAT_HREF} className="kl-textlink">
          Try Kavora
          <ArrowIcon />
        </Link>
      </div>
      <div className="kl-feature-visual" data-reveal aria-hidden="true">
        {visual}
      </div>
    </article>
  );
}

function ThinkVisual() {
  return (
    <div className="kl-panel kl-v-think">
      <div className="kl-v-models">
        <span className="kl-v-model">
          <b>Kavora</b>
          <em>Fast everyday answers</em>
        </span>
        <span className="kl-v-model is-on">
          <b>Kavora Pro</b>
          <em>Deeper reasoning</em>
          <i className="kl-v-check" />
        </span>
        <span className="kl-v-model">
          <b>Kavora Light</b>
          <em>Lowest latency</em>
        </span>
      </div>
      <div className="kl-v-thought">
        <div className="kl-v-thought-head">
          <span className="kl-pulse is-still" />
          Thought Process
          <span className="kl-v-muted">· 9s</span>
          <svg className="kl-v-caret" viewBox="0 0 16 16" width="12" height="12" fill="none">
            <path
              d="m4 6 4 4 4-4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
        <p>
          The user wants a migration plan, not a rewrite. Start from the constraint that both
          schemas must run side by side, then order the steps so each one can be rolled back…
        </p>
      </div>
      <div className="kl-v-toggle-row">
        <span>Think longer</span>
        <span className="kl-v-switch is-on" />
      </div>
    </div>
  );
}

function ResearchVisual() {
  const subqueries = [
    ['Current evidence on the question', 'done'],
    ['Counter-arguments and limitations', 'done'],
    ['Primary sources and datasets', 'active'],
  ];
  const domains = ['arxiv.org', 'nature.com', 'nih.gov', 'acm.org', 'ieee.org'];
  return (
    <div className="kl-panel kl-v-research">
      <div className="kl-v-research-head">
        <span>Deep Research</span>
        <span className="kl-v-progress">
          <i style={{ width: '68%' }} />
        </span>
      </div>
      <p className="kl-v-label">Sub-queries</p>
      <ul className="kl-v-subq">
        {subqueries.map(([text, state]) => (
          <li key={text} data-state={state}>
            <i />
            {text}
          </li>
        ))}
      </ul>
      <p className="kl-v-label">Domains being read</p>
      <div className="kl-v-domains">
        {domains.map((d) => (
          <span key={d}>{d}</span>
        ))}
      </div>
      <p className="kl-v-label">Claim verification</p>
      <ul className="kl-v-claims">
        <li>
          <span className="kl-v-tag is-ok">Verified</span>
          Quoted passage found in the cited source
          <sup className="kl-cite">1</sup>
        </li>
        <li>
          <span className="kl-v-tag is-warn">Conflicting</span>
          Sources disagree on the 2024 figure
          <sup className="kl-cite">3</sup>
        </li>
      </ul>
    </div>
  );
}

const PROVIDERS: { key: ProviderKey; name: string; x: number; y: number }[] = [
  { key: 'github', name: 'GitHub', x: 18, y: 22 },
  { key: 'supabase', name: 'Supabase', x: 82, y: 22 },
  { key: 'linear', name: 'Linear', x: 10, y: 62 },
  { key: 'vercel', name: 'Vercel', x: 90, y: 62 },
  { key: 'figma', name: 'Figma', x: 30, y: 90 },
];

function PluginsVisual() {
  return (
    <div className="kl-panel kl-v-plugins">
      <div className="kl-v-graph">
        <svg className="kl-v-lines" viewBox="0 0 100 100" preserveAspectRatio="none">
          {PROVIDERS.map((p) => (
            <line key={p.key} x1="50" y1="52" x2={p.x} y2={p.y} />
          ))}
          <line x1="50" y1="52" x2="70" y2="90" />
        </svg>
        <span className="kl-v-hub">
          <KavoraMark size={40} />
        </span>
        {PROVIDERS.map((p) => (
          <span key={p.key} className="kl-v-node" style={{ left: `${p.x}%`, top: `${p.y}%` }}>
            <span className="kl-v-node-icon">
              <ProviderMark provider={p.key} />
            </span>
            {p.name}
          </span>
        ))}
        <span className="kl-v-node" style={{ left: '70%', top: '90%' }}>
          <span className="kl-v-node-icon kl-v-mcp">MCP</span>
          Custom MCP
        </span>
      </div>
      <div className="kl-v-approval">
        <div>
          <b>Write step awaiting approval</b>
          <em>linear · create issue</em>
        </div>
        <span className="kl-v-approval-actions">
          <span className="kl-v-btn">Deny</span>
          <span className="kl-v-btn is-primary">Approve</span>
        </span>
      </div>
    </div>
  );
}

function MemoryVisual() {
  const items = [
    ['TypeScript strict mode everywhere', 'Codebase Rules'],
    ['Services talk through one event bus', 'Architecture'],
    ['Explain like a senior reviewer', 'Persona'],
  ];
  return (
    <div className="kl-panel kl-v-memory">
      <div className="kl-v-memory-head">
        <span>Memory Vault</span>
        <span className="kl-v-muted">3 items</span>
      </div>
      <ul className="kl-v-mem-list">
        {items.map(([text, tag]) => (
          <li key={text}>
            <span>{text}</span>
            <em>{tag}</em>
          </li>
        ))}
      </ul>
      <div className="kl-v-sync">
        <span className="kl-v-sync-dot" />
        <span>Server sync is off — memories are saved in this browser only.</span>
      </div>
      <div className="kl-v-toggle-row">
        <span>
          Server sync
          <em>Available when the deployment enables it</em>
        </span>
        <span className="kl-v-switch" />
      </div>
    </div>
  );
}

export function Features() {
  return (
    <section id="features" className="kl-section" aria-labelledby="kl-features-title">
      <div className="kl-container">
        <header className="kl-section-head" data-reveal>
          <p className="kl-eyebrow">Capabilities</p>
          <h2 id="kl-features-title" className="kl-h2">
            Built to show its work.
          </h2>
          <p className="kl-lede">
            Every answer can be traced: the thinking behind it, the sources under it, and the tools
            it touched along the way.
          </p>
        </header>

        <div className="kl-features">
          <FeatureRow
            id="kl-f-think"
            index="01"
            kicker="Reasoning"
            title={
              <>
                Reasoning you can <span className="kl-serif-accent">open up.</span>
              </>
            }
            body="Turn on Think for a hard question and Kavora reasons before it answers. The Thought Process stays beside the reply, collapsed until you want to see how it got there."
            points={[
              'Three tiers: Kavora, Kavora Pro and Kavora Light',
              'Think longer for problems that need more steps',
            ]}
            visual={<ThinkVisual />}
          />
          <FeatureRow
            id="kl-f-research"
            index="02"
            kicker="Web Search & Deep Research"
            title={
              <>
                Research that <span className="kl-serif-accent">cites its sources.</span>
              </>
            }
            body="Web Search grounds an answer in live results and lists every source. Deep Research goes further: it splits the question, reads across domains, and checks claims before it writes the report."
            points={[
              'Citation markers link each claim to a source',
              'Says when search isn’t configured instead of guessing',
            ]}
            visual={<ResearchVisual />}
            flip
          />
          <FeatureRow
            id="kl-f-plugins"
            index="03"
            kicker="Plugins"
            title={
              <>
                Your tools, <span className="kl-serif-accent">on your terms.</span>
              </>
            }
            body="Connect GitHub, Supabase, Linear, Vercel, Figma or your own MCP server. Read-only tools can run on their own; anything that writes waits for you to approve that specific step."
            points={[
              'Tokens are encrypted on the server, never sent to the browser',
              'Model output can never approve an action',
            ]}
            visual={<PluginsVisual />}
          />
          <FeatureRow
            id="kl-f-memory"
            index="04"
            kicker="Memory"
            title={
              <>
                Memory that stays <span className="kl-serif-accent">where you put it.</span>
              </>
            }
            body="Save the facts and preferences you want Kavora to remember in the Memory Vault. They live in your browser by default; server sync only exists when the deployment turns it on."
            points={['Local-first by default', 'Export or delete your data from Settings']}
            visual={<MemoryVisual />}
            flip
          />
        </div>
      </div>
    </section>
  );
}
