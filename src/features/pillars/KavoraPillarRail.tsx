import { KAVORA_PILLARS } from './pillar-registry';

export function KavoraPillarRail() {
  return (
    <section
      className="mx-auto mt-5 w-full max-w-3xl"
      aria-label="Kavora workspace capabilities"
      data-testid="kavora-pillar-rail"
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {KAVORA_PILLARS.map((pillar) => (
          <article
            key={pillar.id}
            className="rounded-[var(--radius-md)] border border-[var(--hairline)] bg-[var(--surface)] px-3 py-2.5 text-left shadow-[var(--shadow-xs)]"
          >
            <p className="text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-[var(--text-faint)]">
              Phase {pillar.phase}
            </p>
            <h3 className="mt-1 text-sm font-semibold text-[var(--text)]">{pillar.title}</h3>
            <p className="mt-1 line-clamp-2 text-xs text-[var(--text-muted)]">
              {pillar.workspaceValue}
            </p>
          </article>
        ))}
      </div>
    </section>
  );
}
