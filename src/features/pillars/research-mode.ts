export type ResearchSource = {
  url: string;
  title: string;
  domain: string;
  publishedAt?: string;
  quote?: string;
};

export type ResearchClaim = { text: string; sourceIndexes: number[]; confidence: number };

export function verifyResearchSources(sources: ResearchSource[]) {
  const seen = new Set<string>();
  return sources.filter((source) => {
    try {
      const url = new URL(source.url);
      if (!['http:', 'https:'].includes(url.protocol) || seen.has(url.href)) return false;
      seen.add(url.href);
      return Boolean(source.title.trim() && source.domain.trim());
    } catch {
      return false;
    }
  });
}

export function buildResearchReport(
  query: string,
  claims: ResearchClaim[],
  sources: ResearchSource[],
) {
  const verified = verifyResearchSources(sources);
  const findings = claims.filter(
    (claim) => claim.confidence >= 0.5 && claim.sourceIndexes.some((index) => verified[index]),
  );
  return {
    title: `Research: ${query.trim().slice(0, 120)}`,
    query: query.trim(),
    findings,
    sources: verified,
    followUps: [
      `What evidence could disprove the strongest finding about ${query.trim()}?`,
      `Which source for ${query.trim()} should be checked next?`,
      `What changed most recently about ${query.trim()}?`,
    ],
  };
}
