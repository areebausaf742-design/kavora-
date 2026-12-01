// @vitest-environment node
/**
 * Research planning + multi-hop query generation.
 *
 * The engine must (a) build researchable queries from conversational prompts,
 * (b) branch a depth hop on entities its pages actually revealed, and (c) never
 * exceed the hard search budget while doing so.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEEP_RESEARCH_MAX_SEARCHES,
  branchCoverage,
  buildEntityFollowUps,
  extractResearchEntities,
  fallbackSubQueries,
  runDeepResearch,
  type DeepResearchComplete,
} from '@/server/research/deep-research-engine';
import type { DeepResearchEvent } from '@/types/deep-research';

beforeEach(() => {
  vi.stubEnv('TAVILY_SEARCH_API_KEY', 'tvly-test-key-9999');
  return () => vi.unstubAllEnvs();
});

const PUBLIC_LOOKUP = async () => ['93.184.216.34'];
const NOW = () => Date.parse('2026-11-30T12:00:00.000Z');

const ALPHA_TEXT =
  'Alpha Systems field review of container homes in coastal regions. ' +
  'After nine years of oceanfront exposure, galvanized containers retained 94 percent structural integrity. ' +
  'The Beta Chamber Protocol salt-spray method was used for the accelerated coupons.';

const BRIEF =
  '## Executive Brief\nGrounded summary. [1]\n\n' +
  '## Sub-question Answers\n1. Answered. [1]\n\n' +
  '## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n\n' +
  '## Conflicts / Limitations\n- None.\n\n';

describe('research planning', () => {
  it('strips conversational framing so generated queries are searchable', () => {
    const subQueries = fallbackSubQueries(
      "Could you please explain what the current evidence says about container homes durability in coastal regions?",
    );
    expect(subQueries).toHaveLength(3);
    for (const sub of subQueries) {
      expect(sub.question.toLowerCase()).not.toContain('could you please');
      expect(sub.question).toContain('container homes durability');
    }
  });

  it('scores coverage from real term overlap and source depth, not one shared word', () => {
    const terms = ['durability', 'corrosion', 'galvanized'];
    expect(branchCoverage([], terms)).toBe(0);
    const thin = branchCoverage(
      [{ title: 'Only durability', snippet: '', fullText: 'durability mentioned once' }],
      terms,
    );
    const broad = branchCoverage(
      [
        { title: 'Galvanized corrosion', snippet: '', fullText: 'galvanized corrosion durability' },
        { title: 'More', snippet: '', fullText: 'galvanized corrosion durability' },
      ],
      terms,
    );
    expect(thin).toBeLessThan(0.5);
    expect(broad).toBeGreaterThan(thin);
    expect(broad).toBeLessThanOrEqual(1);
  });

  it('extracts repeated and multi-word entities only', () => {
    const entities = extractResearchEntities([
      'Alpha Systems published the Alpha Systems report. Gulf exposure was noted in the Gulf.',
      'Beta Chamber Protocol ran again.',
    ]);
    expect(entities).toContain('Alpha Systems');
    expect(entities).toContain('Beta Chamber Protocol');
    // A single capitalized mention of a common word is not an entity.
    expect(entities).not.toContain('After');
    expect(new Set(entities).size).toBe(entities.length);
  });

  it('builds follow-up questions that keep the research subject', () => {
    const followUps = buildEntityFollowUps('container homes durability', ['Alpha Systems']);
    expect(followUps).toHaveLength(1);
    expect(followUps[0]?.question).toContain('Alpha Systems');
    expect(followUps[0]?.question).toContain('container homes durability');
    expect(followUps[0]?.branchId).toMatch(/^sq-entity-/);
  });
});

describe('multi-hop execution', () => {
  function routeFetch(calls: string[]) {
    return vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.tavily.com/search') {
        const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
        const query = body.query ?? '';
        calls.push(query);
        // Every branch answers with its own domain so each sub-query is covered
        // and the run takes the depth-hop path rather than the gap path.
        const isCritique = /criticism|limitations/.test(query);
        const isUpdates = /latest developments/.test(query);
        const slug = isCritique ? 'critique' : isUpdates ? 'updates' : 'evidence';
        const host = isCritique ? 'beta-lab.org' : isUpdates ? 'gamma-coast.example.com' : 'alpha-source.com';
        return new Response(
          JSON.stringify({
            results: [
              {
                title: `Alpha Systems field review (${slug})`,
                url: `https://${host}/${slug}`,
                content: 'Field data on coastal containers.',
                raw_content: ALPHA_TEXT,
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('unavailable', { status: 503 });
    });
  }

  const completer: DeepResearchComplete = async (_messages, options) => {
    if (options.maxTokens <= 300) return '{}';
    options.onDelta?.(`${BRIEF}<verified_claims>[]</verified_claims>`);
    return `${BRIEF}<verified_claims>[]</verified_claims>`;
  };

  it('runs a depth hop on discovered entities and stays inside the search budget', async () => {
    const searches: string[] = [];
    const events: DeepResearchEvent[] = [];
    const result = await runDeepResearch({
      runId: 'run-multihop-0000001',
      query: 'container homes durability',
      // Force the thin-evidence path so the depth hop is deterministic.
      fetchImpl: routeFetch(searches),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: completer,
      emit: (event) => events.push(event),
    });

    expect(searches.length).toBeLessThanOrEqual(DEEP_RESEARCH_MAX_SEARCHES);
    expect(result.searchesUsed).toBe(searches.length);
    // The depth hop searched the entity, not just the original question again.
    expect(searches.some((query) => query.startsWith('Alpha Systems'))).toBe(true);
    const hop2 = events.find((event) => event.type === 'hop_start' && event.hop === 2);
    expect(hop2).toBeDefined();
    if (hop2?.type === 'hop_start') {
      expect(hop2.skipped).toBeUndefined();
      expect(hop2.label).toMatch(/follow-up/i);
    }
    expect(result.status).toBe('complete');
  }, 15_000);

  it('emits progress frames so a silent synthesis cannot look like a dead stream', async () => {
    const events: DeepResearchEvent[] = [];
    await runDeepResearch({
      runId: 'run-progress-0000001',
      query: 'container homes durability',
      fetchImpl: routeFetch([]),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: completer,
      emit: (event) => events.push(event),
    });

    const stages = events.flatMap((event) => (event.type === 'progress' ? [event.stage] : []));
    expect(stages).toContain('reading');
    expect(stages).toContain('synthesis');
    // Progress never carries the brief: deltas do that.
    expect(events.some((event) => event.type === 'delta')).toBe(true);
  }, 15_000);
});
