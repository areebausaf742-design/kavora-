// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  checkEntityNumberOverlap,
  normalizeForQuoteMatch,
  verifyClaims,
  type EvidenceSourceText,
} from '@/server/research/claim-verifier';

const SOURCE_ALPHA: EvidenceSourceText = {
  citationIndex: 1,
  url: 'https://alpha-analys.is/nimbus-report',
  title: 'Nimbus validation report',
  domain: 'alpha-analys.is',
  retrievedAt: '2026-11-30T09:00:00.000Z',
  fullText: [
    'Nimbus project update from the Grenoble facility.',
    'The Nimbus battery achieved 412 watt-hours per kilogram during its 2025 validation run, according to the engineering team lead.',
    'Independent reviewers reproduced the measurement under IEC 62660-3 conditions before publication of this report.',
    'The pilot line now runs at 60 percent yield with weekly batch reviews.',
  ].join('\n'),
};

const SOURCE_BETA: EvidenceSourceText = {
  citationIndex: 2,
  url: 'https://beta-journal.example.com/nimbus-critique',
  title: 'Nimbus claims fall short',
  domain: 'beta-journal.example.com',
  retrievedAt: '2026-11-30T10:30:00.000Z',
  fullText: [
    'A skeptical look at the Nimbus announcement.',
    'The Nimbus battery achieved 118 watt-hours per kilogram in the independent lab retest carried out in March 2026.',
    'Reviewers cite thermal throttling and packaging overhead as reasons for the lower figure.',
  ].join('\n'),
};

const SOURCE_GAMMA: EvidenceSourceText = {
  citationIndex: 3,
  url: 'https://gamma-docs.example.org/process',
  title: 'IEC 62660-3 procedure summary',
  domain: 'gamma-docs.example.org',
  retrievedAt: '2026-11-29T08:00:00.000Z',
  fullText:
    'IEC 62660-3 specifies discharge tests for secondary lithium-ion cells.\nMeasurements must follow a controlled temperature profile with dual-channel logging and independent witnesses.',
};

const sources = [SOURCE_ALPHA, SOURCE_BETA, SOURCE_GAMMA];

describe('normalizeForQuoteMatch', () => {
  it('collapses whitespace, case and fancy punctuation deterministically', () => {
    const a = normalizeForQuoteMatch('“The  Nimbus\n\tBattery”\u00a0— 412 Wh/kg…');
    const b = normalizeForQuoteMatch('"the nimbus battery" - 412 wh/kg...');
    expect(a).toBe(b);
    expect(a).toBe('"the nimbus battery" - 412 wh/kg...');
    expect(normalizeForQuoteMatch('a\u200bb\u00adc')).toBe('abc');
  });
});

describe('checkEntityNumberOverlap', () => {
  it('requires a shared number when the claim carries numbers', () => {
    expect(checkEntityNumberOverlap('Density reached 412 Wh/kg in 2025.', 'density reached 412 Wh/kg in its 2025 validation run').ok).toBe(true);
    expect(checkEntityNumberOverlap('Density reached 999 Wh/kg.', 'density reached 412 Wh/kg in its 2025 validation run').ok).toBe(false);
  });

  it('requires a shared entity when the claim carries capitalized entities', () => {
    expect(checkEntityNumberOverlap('Grenoble engineers confirmed the result.', 'the grenoble facility reported the result').ok).toBe(true);
    expect(checkEntityNumberOverlap('Berlin engineers confirmed the result.', 'the grenoble facility reported the result').ok).toBe(false);
  });

  it('falls back to content-word overlap otherwise', () => {
    const ok = checkEntityNumberOverlap('yield improved across weekly batch reviews', 'the pilot line now runs at 60 percent yield with weekly batch reviews');
    expect(ok.ok).toBe(true);
    const weak = checkEntityNumberOverlap('volcanic spoons wandering marimba', 'the pilot line runs batches every week');
    expect(weak.ok).toBe(false);
  });
});

describe('verifyClaims — pass / fail paths', () => {
  const goodQuote = 'The Nimbus battery achieved 412 watt-hours per kilogram during its 2025 validation run';

  it('verifies a claim whose quote is genuinely present (whitespace-normalized)', () => {
    const { claims, summary } = verifyClaims({
      claims: [{ claim: 'Nimbus reached 412 Wh/kg in 2025.', exactQuote: goodQuote, sourceIndex: 1 }],
      sources,
    });
    expect(summary).toEqual({ verified: 1, conflicting: 0, unverified: 0 });
    expect(claims[0]).toMatchObject({ status: 'verified', citationIndex: 1, sourceDomain: 'alpha-analys.is' });
    expect(claims[0]?.retrievedAt).toBe('2026-11-30T09:00:00.000Z');
  });

  it('matches quotes across line breaks, smart quotes and dash variants', () => {
    // Whitespace, line breaks, non-breaking spaces and case differ from the page;
    // smart-quote and dash folding are covered by the normalizeForQuoteMatch suite above.
    const fancy = 'THE  NIMBUS\nbattery achieved 412 watt-hours per kilogram   during its\u00a02025 validation\nrun';
    const { claims } = verifyClaims({
      claims: [{ claim: 'Nimbus reached 412 Wh/kg in 2025.', exactQuote: fancy, sourceIndex: 1 }],
      sources,
    });
    expect(claims[0]?.status).toBe('verified');
  });

  it('flags a claim whose quote does not appear in the fetched page', () => {
    const { claims, summary } = verifyClaims({
      claims: [{ claim: 'Nimbus reached 412 Wh/kg in 2025.', exactQuote: 'Nimbus achieved a completely fabricated 900 watt-hours per kilogram figure during 2025 trials', sourceIndex: 1 }],
      sources,
    });
    expect(summary.verified).toBe(0);
    expect(claims[0]?.status).toBe('unverified');
    expect(claims[0]?.note).toMatch(/not found/i);
  });

  it('rejects quotes shorter than 25 normalized characters even if present', () => {
    const { claims } = verifyClaims({
      claims: [{ claim: 'Nimbus reached 412 Wh/kg in 2025.', exactQuote: 'battery achieved 412', sourceIndex: 1 }],
      sources,
    });
    expect(claims[0]?.status).toBe('unverified');
    expect(claims[0]?.note).toMatch(/shorter than 25/i);
  });

  it('rejects a gamed claim that shares no number/entity/content with its quote', () => {
    const quote = 'Independent reviewers reproduced the measurement under IEC 62660-3 conditions before publication of this report.';
    const { claims } = verifyClaims({
      claims: [{ claim: 'The volcano erupted for 999 seconds near the registry office in 2024.', exactQuote: quote, sourceIndex: 1 }],
      sources,
    });
    expect(claims[0]?.status).toBe('unverified');
  });

  it('drops malformed claims outright instead of inventing citations for them', () => {
    const { claims } = verifyClaims({
      claims: [
        { claim: '', exactQuote: goodQuote, sourceIndex: 1 },
        { claim: 'Nimbus reached 412 Wh/kg in 2025.', exactQuote: '', sourceIndex: 1 },
        { claim: 'Ghost source claim about 412 Wh/kg.', exactQuote: goodQuote, sourceIndex: 99 },
        { claim: 'Short index claim about 412 Wh/kg.', exactQuote: goodQuote, sourceIndex: 0 },
      ],
      sources,
    });
    expect(claims).toHaveLength(0);
  });

  it('caps the number of claims evaluated', () => {
    const many = Array.from({ length: 12 }, (_, index) => ({
      claim: `Nimbus reached 412 Wh/kg in 2025. (variant ${index})`,
      exactQuote: goodQuote,
      sourceIndex: 1,
    }));
    const { claims } = verifyClaims({ claims: many, sources, maxClaims: 4 });
    expect(claims).toHaveLength(4);
  });
});

describe('verifyClaims — conflict detection', () => {
  it('marks quotes that disagree across sources as conflicting, never verified', () => {
    const { claims, summary, conflicts } = verifyClaims({
      claims: [
        {
          claim: 'Nimbus achieved 412 Wh/kg in 2025 validation.',
          exactQuote: 'The Nimbus battery achieved 412 watt-hours per kilogram during its 2025 validation run',
          sourceIndex: 1,
          topic: 'battery-density',
          stance: 'supports',
        },
        {
          claim: 'Nimbus achieved only 118 Wh/kg in the March 2026 retest.',
          exactQuote: 'The Nimbus battery achieved 118 watt-hours per kilogram in the independent lab retest carried out in March 2026',
          sourceIndex: 2,
          topic: 'battery-density',
          stance: 'contradicts',
        },
      ],
      sources,
    });
    expect(claims.map((claim) => claim.status)).toEqual(['conflicting', 'conflicting']);
    expect(summary.conflicting).toBe(2);
    expect(conflicts).toEqual([{ topic: 'battery-density', citationIndexes: [1, 2] }]);
    // Conflicting quotes from both sides stay visible; nothing is smoothed over.
    expect(claims[0]?.exactQuote).toContain('412');
    expect(claims[1]?.exactQuote).toContain('118');
  });

  it('does not manufacture a conflict when quotes agree', () => {
    const shared = 'IEC 62660-3 specifies discharge tests for secondary lithium-ion cells.';
    const { claims, conflicts } = verifyClaims({
      claims: [
        { claim: 'IEC 62660-3 specifies discharge tests for lithium-ion cells.', exactQuote: shared, sourceIndex: 3, topic: 'test-standard', stance: 'supports' },
        { claim: 'IEC 62660-3 covers discharge testing of lithium-ion cells.', exactQuote: shared, sourceIndex: 3, topic: 'test-standard', stance: 'supports' },
      ],
      sources,
    });
    expect(conflicts).toEqual([]);
    expect(claims.every((claim) => claim.status === 'verified')).toBe(true);
  });

  it('detects number disagreement across sources sharing an entity even without stances', () => {
    const { claims, conflicts } = verifyClaims({
      claims: [
        {
          claim: 'Nimbus hit 412 Wh/kg.',
          exactQuote: 'The Nimbus battery achieved 412 watt-hours per kilogram during its 2025 validation run',
          sourceIndex: 1,
          topic: 'battery-density',
        },
        {
          claim: 'Nimbus hit 118 Wh/kg.',
          exactQuote: 'The Nimbus battery achieved 118 watt-hours per kilogram in the independent lab retest carried out in March 2026',
          sourceIndex: 2,
          topic: 'battery-density',
        },
      ],
      sources,
    });
    expect(claims.map((claim) => claim.status)).toEqual(['conflicting', 'conflicting']);
    expect(conflicts[0]?.topic).toBe('battery-density');
  });

  it('does not flag cross-source claims about different numbers for different topics', () => {
    const { claims } = verifyClaims({
      claims: [
        {
          claim: 'Nimbus hit 412 Wh/kg in validation.',
          exactQuote: 'The Nimbus battery achieved 412 watt-hours per kilogram during its 2025 validation run',
          sourceIndex: 1,
          topic: 'battery-density',
        },
        {
          claim: 'The pilot line now runs at 60 percent yield.',
          exactQuote: 'The pilot line now runs at 60 percent yield with weekly batch reviews',
          sourceIndex: 1,
          topic: 'manufacturing-yield',
        },
      ],
      sources,
    });
    expect(claims.every((claim) => claim.status === 'verified')).toBe(true);
  });
});
