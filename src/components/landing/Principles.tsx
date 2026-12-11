const PRINCIPLES = [
  {
    n: '01',
    title: 'Intelligence with clarity.',
    body: 'Reasoning sits in a Thought Process you can open, and researched answers carry citation markers back to their sources. You can check how an answer was reached, not just read it.',
  },
  {
    n: '02',
    title: 'Honest about limitations.',
    body: 'When Web Search isn’t configured, Kavora says so and refuses the grounded turn rather than answering without sources. Deep Research labels claims as verified, conflicting or unverified.',
  },
  {
    n: '03',
    title: 'Control over your tools and data.',
    body: 'Write actions wait for your approval, step by step. Memory stays in your browser unless server sync is enabled, and you can export or delete your data whenever you like.',
  },
];

export function Principles() {
  return (
    <section className="kl-section kl-principles" aria-labelledby="kl-principles-title">
      <div className="kl-container">
        <header className="kl-section-head" data-reveal>
          <p className="kl-eyebrow">Principles</p>
          <h2 id="kl-principles-title" className="kl-h2">
            What we won’t <span className="kl-serif-accent">compromise on.</span>
          </h2>
        </header>
        <ol className="kl-principle-list">
          {PRINCIPLES.map((p) => (
            <li key={p.n} className="kl-principle" data-reveal>
              <span className="kl-principle-n">{p.n}</span>
              <h3 className="kl-principle-title">{p.title}</h3>
              <p className="kl-body">{p.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
