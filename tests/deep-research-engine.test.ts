// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEEP_RESEARCH_MAX_SEARCHES,
  runDeepResearch,
  type DeepResearchComplete,
  type DeepResearchEngineOptions,
} from '@/server/research/deep-research-engine';
import { RESEARCH_DEADLINE_EXCEEDED_MESSAGE } from '@/types/deep-research';
import type { DeepResearchEvent, SteeringSignal } from '@/types/deep-research';

beforeEach(() => {
  vi.stubEnv('TAVILY_SEARCH_API_KEY', 'tvly-test-key-9999');
  return () => vi.unstubAllEnvs();
});

const PUBLIC_LOOKUP = async () => ['93.184.216.34'];
const NOW = () => Date.parse('2026-11-30T12:00:00.000Z');

const QUERY = 'container homes durability in coastal regions';
const EVIDENCE_Q = `${QUERY}: key facts, data, and primary sources`;
const CRITIQUE_Q = `${QUERY}: criticism, limitations, and open risks`;
const UPDATES_Q = `${QUERY}: latest developments and current state`;
const COUNTER_1 = `${QUERY} criticism limitations`;
const COUNTER_2 = `${QUERY} controversy conflicting evidence debunked`;

const hit = (title: string, url: string, content: string, rawContent?: string) => ({
  title,
  url,
  content,
  ...(rawContent ? { raw_content: rawContent } : {}),
});

const ALPHA_TEXT =
  'Alpha Systems field review of container homes in coastal regions. ' +
  'After nine years of oceanfront exposure in the Gulf, galvanized containers with 120 micron marine-grade coating retained 94 percent structural integrity. ' +
  'Corrosion was concentrated at cut edges and welds, which required sealed treatment at install. ' +
  'Anchors embedded in engineered slabs survived Category 2 wind events with no measurable displacement. ' +
  'Maintenance cadence averaged fourteen percent of a framed build over the same decade.';

const BETA_TEXT =
  'Beta Lab retest challenges the container-home durability story. ' +
  'Their 2026 chamber study measured significant section loss in salt-spray conditions after five simulated years, well below the nine-year horizon in the field review. ' +
  'The authors attribute early failures to editions of corten steel below specification and poor edge sealing. ' +
  'They recommend rejecting units without certified coating documentation for occupied coastal projects.';

const GAMMA_TEXT =
  'Gamma Coast latest developments on coastal container housing. ' +
  'Ports in two southern states began certified refurbishing programs in 2026, issuing per-unit coating and weld certificates. ' +
  'Insurance underwriters now price certified coastal container homes within five percent of stick-built equivalents. ' +
  'Regulators updated the floodplain guidance to require engineered anchoring above base flood elevation.';

const SHARED_TEXT =
  'Delta Directory overview of coastal building materials and maintenance budgeting. ' +
  'Coastal exposure generally accelerates corrosion of unprotected fasteners and cut edges across framing types. ' +
  'Budget lines should anticipate five-year recoating cycles within two hundred meters of salt water. ' +
  'Galvanization thickness is the single best predictor of fastener survival in salt-laden air.';

const PAGE_HTML: Record<string, string> = {
  'https://alpha-source.com/field-review': ALPHA_TEXT,
  'https://shared-build.example.net/materials': SHARED_TEXT,
  'https://beta-lab.org/retest': BETA_TEXT,
  'https://gamma-coast.example.com/updates': GAMMA_TEXT,
};

function pageHtml(text: string, title: string): string {
  return `<!doctype html><html><head><title>${title}</title></head><body><main><article><p>${text}</p></article></main></body></html>`;
}

interface MockTavilyOptions {
  /** Queries that should return zero results (to force gap detection). */
  emptyQueries?: Set<string>;
  /** Queries that should fail with HTTP 500. */
  failingQueries?: Set<string>;
}

/** Build a fetch mock that serves canned Tavily results and page HTML. */
function createFetchMock(tavily: MockTavilyOptions = {}) {
  const calls: Array<{ url: string; body?: unknown }> = [];
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'https://api.tavily.com/search') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
      calls.push({ url, body });
      const query = body.query ?? '';
      if (tavily.failingQueries?.has(query)) {
        return new Response('upstream', { status: 500 });
      }
      if (tavily.emptyQueries?.has(query)) {
        return new Response(JSON.stringify({ query, results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      let results: Array<Record<string, unknown>>;
      if (query === EVIDENCE_Q) {
        results = [
          hit('Alpha Systems field review', 'https://alpha-source.com/field-review', 'Field data on coastal containers.', ALPHA_TEXT),
          hit('Delta materials overview', 'https://shared-build.example.net/materials', 'General coastal materials guidance.', SHARED_TEXT),
        ];
      } else if (query === CRITIQUE_Q) {
        results = [
          hit('Beta Lab retest', 'https://beta-lab.org/retest', 'Independent retest contradicts field review.', BETA_TEXT),
        ];
      } else if (query === UPDATES_Q) {
        results = [
          hit('Gamma Coast updates', 'https://gamma-coast.example.com/updates', '2026 port refurbishing programs.', GAMMA_TEXT),
        ];
      } else if (query === COUNTER_1 || query === COUNTER_2) {
        results = [
          hit('Beta Lab retest', 'https://beta-lab.org/retest', 'Independent retest contradicts field review.', BETA_TEXT),
        ];
      } else {
        results = [
          hit('Delta materials overview', 'https://shared-build.example.net/materials', 'General coastal materials guidance.', SHARED_TEXT),
        ];
      }
      return new Response(JSON.stringify({ query, results }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    const page = PAGE_HTML[url];
    if (page) {
      return new Response(pageHtml(page, url), {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    }
    throw new Error(`Unexpected outbound request: ${url}`);
  });
  return { fetchMock, calls };
}

function collectEvents(): { events: DeepResearchEvent[]; emit: (event: DeepResearchEvent) => void } {
  const events: DeepResearchEvent[] = [];
  return { events, emit: (event) => events.push(event) };
}

/** Minimal successful synthesis lane; an unparsable plan reply keeps the deterministic sub-queries. */
const briefCompleter: DeepResearchComplete = async (_messages, options) => {
  if (options.maxTokens <= 300) return '{}';
  const brief =
    '## Executive Brief\nGrounded summary. [1]\n\n' +
    '## Sub-question Answers\n1. Answered. [1]\n\n' +
    '## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n\n' +
    '## Conflicts / Limitations\n- None.\n\n' +
    '<verified_claims>[]</verified_claims>';
  options.onDelta?.(brief);
  return brief;
};

function makeOptions(
  overrides: Partial<DeepResearchEngineOptions> & Pick<DeepResearchEngineOptions, 'runId'>,
): DeepResearchEngineOptions {
  const { events, emit } = collectEvents();
  return {
    query: QUERY,
    lookup: PUBLIC_LOOKUP,
    now: NOW,
    complete: null,
    emit,
    ...overrides,
  };
}

describe('runDeepResearch — multi-hop with budgeted searches', () => {
  it('runs hop 1, skips hop 2 when covered, runs adversarial hop 3, and stays under the search cap', async () => {
    const { fetchMock, calls } = createFetchMock();
    const { events, emit } = collectEvents();
    const result = await runDeepResearch({
      runId: 'run-happy-00000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: briefCompleter,
      emit,
    });

    // Hop 1 (3 sub-queries) + Hop 3 disproof (2 counter-queries) = 5 searches; Hop 2 skipped.
    const tavilyCalls = calls.filter((call) => call.url === 'https://api.tavily.com/search');
    expect(tavilyCalls.length).toBe(5);
    expect(result.searchesUsed).toBe(5);
    expect(result.searchesUsed).toBeLessThanOrEqual(DEEP_RESEARCH_MAX_SEARCHES);

    const hop2 = events.find((event) => event.type === 'hop_start' && event.hop === 2);
    expect(hop2).toMatchObject({ skipped: true, reason: 'Hop 1 already covered the gaps.' });
    const disproof = events.find((event) => event.type === 'disproof_start');
    expect(disproof).toBeDefined();
    expect(events.at(-1)?.type).toBe('complete');
    expect(events.some((event) => event.type === 'verified_claims')).toBe(true);
    expect(result.markdown).toContain('Executive Brief');
    expect(result.sources.length).toBeGreaterThan(0);
    expect(result.aborted).toBe(false);
    expect(result.status).toBe('complete');
  });

  it('fires the gap follow-up for an uncovered branch and never exceeds the 6-search cap', async () => {
    const { fetchMock, calls } = createFetchMock({ emptyQueries: new Set([UPDATES_Q]) });
    const { events, emit } = collectEvents();
    const result = await runDeepResearch({
      runId: 'run-gap-0000000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: null,
      emit,
    });

    const tavilyQueries = calls
      .filter((call) => call.url === 'https://api.tavily.com/search')
      .map((call) => (call.body as { query: string }).query);
    expect(tavilyQueries).toContain(UPDATES_Q);
    // 3 (hop 1) + 1 (gap follow-up for the empty branch) + 2 disproof = 6 — the ceiling.
    expect(tavilyQueries).toHaveLength(6);
    expect(result.searchesUsed).toBe(DEEP_RESEARCH_MAX_SEARCHES);

    const hop2 = events.find((event) => event.type === 'hop_start' && event.hop === 2);
    expect(hop2).toMatchObject({ hop: 2 });
    expect(hop2 && 'skipped' in hop2 ? hop2.skipped : undefined).toBeUndefined();
    expect(result.searchesUsed).toBeLessThanOrEqual(DEEP_RESEARCH_MAX_SEARCHES);
  });

  it('assigns citation indexes only to readable pages and exposes source metadata', async () => {
    const { fetchMock } = createFetchMock();
    const { events, emit } = collectEvents();
    const result = await runDeepResearch({
      runId: 'run-sources-0000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: null,
      emit,
    });

    const reads = events.filter((event) => event.type === 'source_read' && event.ok);
    expect(reads.length).toBeGreaterThan(0);
    const indexes = reads.map((event) => (event.type === 'source_read' ? event.citationIndex : 0));
    expect(new Set(indexes).size).toBe(indexes.length);
    for (const source of result.sources) {
      expect(source.url).toMatch(/^https:\/\//);
      expect(source.domain).toBeTruthy();
      expect(source.title).toBeTruthy();
    }
  });

  it('returns aborted immediately when the signal is already aborted', async () => {
    const { fetchMock, calls } = createFetchMock();
    const { emit } = collectEvents();
    const controller = new AbortController();
    controller.abort();
    const result = await runDeepResearch({
      runId: 'run-abort-00000001',
      query: QUERY,
      signal: controller.signal,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: null,
      emit,
    });
    expect(result.aborted).toBe(true);
    expect(result.searchesUsed).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe('runDeepResearch — steering actions', () => {
  const stopEarlySignal: SteeringSignal = {
    id: 'sig-stop-1',
    action: 'stopEarly',
    receivedAt: '2026-11-30T12:00:01.000Z',
  };

  it('stopEarly skips hops 2 and 3 and synthesizes from partial evidence', async () => {
    const { fetchMock, calls } = createFetchMock();
    const { events, emit } = collectEvents();
    let polls = 0;
    const result = await runDeepResearch({
      runId: 'run-stop-0000000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: briefCompleter,
      pollSteering: async () => (polls++ === 0 ? [stopEarlySignal] : []),
      emit,
    });

    const tavilyQueries = calls
      .filter((call) => call.url === 'https://api.tavily.com/search')
      .map((call) => (call.body as { query: string }).query);
    expect(tavilyQueries).toEqual([EVIDENCE_Q, CRITIQUE_Q, UPDATES_Q]);
    const hop2 = events.find((event) => event.type === 'hop_start' && event.hop === 2);
    const hop3 = events.find((event) => event.type === 'hop_start' && event.hop === 3);
    expect(hop2).toMatchObject({ skipped: true, reason: 'Stopped early by user before Hop 2.' });
    expect(hop3).toMatchObject({ skipped: true, reason: 'Stopped early by user.' });
    expect(result.stoppedEarly).toBe(true);
    const complete = events.find((event) => event.type === 'complete');
    expect(complete).toMatchObject({ stoppedEarly: true });
    expect(result.markdown).toContain('Stopped early');
  });

  it('banDomain excludes that domain from reads before synthesis', async () => {
    const { fetchMock } = createFetchMock();
    const { events, emit } = collectEvents();
    const ban: SteeringSignal = {
      id: 'sig-ban-1',
      action: 'banDomain',
      domain: 'beta-lab.org',
      receivedAt: '2026-11-30T12:00:01.000Z',
    };
    let polls = 0;
    const result = await runDeepResearch({
      runId: 'run-ban-0000000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: null,
      pollSteering: async () => (polls++ === 0 ? [ban] : []),
      emit,
    });

    const reads = events.filter((event) => event.type === 'source_read');
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((event) => event.type !== 'source_read' || event.domain !== 'beta-lab.org')).toBe(true);
    expect(result.sources.some((source) => source.domain === 'beta-lab.org')).toBe(false);
  });

  it('addHint is injected into the synthesis prompt as a user instruction', async () => {
    const { fetchMock } = createFetchMock();
    const { emit } = collectEvents();
    const hint: SteeringSignal = {
      id: 'sig-hint-1',
      action: 'addHint',
      hint: 'prefer official port authority data',
      receivedAt: '2026-11-30T12:00:01.000Z',
    };
    const prompts: string[] = [];
    const recordingCompleter: DeepResearchComplete = async (messages, options) => {
      prompts.push(messages.map((message) => message.content).join('\n\n'));
      if (options.maxTokens <= 300) {
        return JSON.stringify({
          subQueries: [
            { id: 'sq-a', question: EVIDENCE_Q },
            { id: 'sq-b', question: CRITIQUE_Q },
          ],
        });
      }
      const text = '## Executive Brief\nGrounded. [1]\n\n## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n\n## Conflicts / Limitations\n- None.\n\n<verified_claims>[]</verified_claims>';
      options.onDelta?.(text);
      return text;
    };
    let polls = 0;
    await runDeepResearch({
      runId: 'run-hint-0000000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: recordingCompleter,
      pollSteering: async () => (polls++ === 0 ? [hint] : []),
      emit,
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('User steering hints');
    expect(prompts[1]).toContain('prefer official port authority data');
  });
});

describe('runDeepResearch — end-to-end claim verification', () => {
  const pageIndex = (text: string, needle: string): string => text.indexOf(needle) >= 0 ? 'found' : 'missing';

  /**
   * Synthesis completer that cites sources by the indexes printed in the
   * evidence block, so the test does not depend on read order.
   */
  const claimsCompleter: DeepResearchComplete = async (messages, options) => {
    if (options.maxTokens <= 300) {
      return JSON.stringify({
        subQueries: [
          { id: 'sq-a', question: EVIDENCE_Q },
          { id: 'sq-b', question: CRITIQUE_Q },
        ],
      });
    }
    const prompt = messages.map((message) => message.content).join('\n\n');
    const domainToIndex = new Map<string, number>();
    for (const match of prompt.matchAll(/\[(\d+)\] "[^"]*"\n\s*Domain: ([^\s·]+)/g)) {
      domainToIndex.set(match[2]!, Number(match[1]));
    }
    const alpha = domainToIndex.get('alpha-source.com');
    const beta = domainToIndex.get('beta-lab.org');
    expect(alpha, 'alpha source must be in the evidence').toBeDefined();
    expect(beta, 'beta source must be in the evidence').toBeDefined();
    const claims = [
      {
        claim: 'Container homes retained 94 percent structural integrity after nine years of oceanfront exposure.',
        exactQuote: 'galvanized containers with 120 micron marine-grade coating retained 94 percent structural integrity',
        sourceIndex: alpha,
        topic: 'container-durability',
        stance: 'supports',
      },
      {
        claim: 'Salt-spray chambers show container steel loses section within five simulated years.',
        exactQuote: 'significant section loss in salt-spray conditions after five simulated years',
        sourceIndex: beta,
        topic: 'container-durability',
        stance: 'contradicts',
      },
      {
        claim: 'The pilot line program guarantees fifty-year corrosion-free deployment.',
        exactQuote: 'container galvanized 50-year corrosion warranty coast certified fabricator',
        sourceIndex: beta,
        topic: 'warranty-claims',
      },
    ];
    const brief =
      '## Executive Brief\nField and lab data disagree on coastal durability. [1][2]\n\n' +
      '## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n| 94% integrity | [1] | Contested |\n\n' +
      '## Conflicts / Limitations\n- The field review and the chamber retest disagree.\n\n' +
      `<verified_claims>${JSON.stringify(claims)}</verified_claims>`;
    options.onDelta?.(brief);
    return brief;
  };

  it('emits verified / conflicting / unverified claims and hides the claims block from streamed text', async () => {
    const { fetchMock } = createFetchMock();
    const { events, emit } = collectEvents();
    const result = await runDeepResearch({
      runId: 'run-claims-00000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: claimsCompleter,
      emit,
    });

    expect(pageIndex(ALPHA_TEXT, '94 percent structural integrity')).toBe('found');

    const deltaText = events
      .filter((event) => event.type === 'delta')
      .map((event) => (event.type === 'delta' ? event.content : ''))
      .join('');
    expect(deltaText).toContain('Executive Brief');
    expect(deltaText).not.toContain('<verified_claims>');
    expect(deltaText).not.toContain('container-durability');

    const verified = events.find((event) => event.type === 'verified_claims');
    expect(verified).toBeDefined();
    if (verified?.type !== 'verified_claims') throw new Error('unreachable');
    const byTopic = new Map(verified.claims.map((claim) => [claim.topic, claim]));
    expect(byTopic.get('container-durability')?.status).toBe('conflicting');
    const conflictingCount = verified.claims.filter((claim) => claim.status === 'conflicting').length;
    expect(conflictingCount).toBe(2);
    expect(verified.summary.conflicting).toBe(2);
    // The fabricated 50-year warranty quote does not exist in the evidence: unverified.
    expect(byTopic.get('warranty-claims')?.status).toBe('unverified');

    const verifyingIndex = events.findIndex((event) => event.type === 'verifying');
    const claimsIndex = events.findIndex((event) => event.type === 'verified_claims');
    const completeIndex = events.findIndex((event) => event.type === 'complete');
    expect(verifyingIndex).toBeLessThan(claimsIndex);
    expect(claimsIndex).toBeLessThan(completeIndex);
  });

  it('excludes a steering-banned source from the synthesis evidence entirely', async () => {
    const { fetchMock } = createFetchMock();
    const { events, emit } = collectEvents();
    let polls = 0;
    let synthesisPrompt = '';
    const recordingCompleter: DeepResearchComplete = async (messages, options) => {
      if (options.maxTokens <= 300) {
        return JSON.stringify({
          subQueries: [
            { id: 'sq-a', question: EVIDENCE_Q },
            { id: 'sq-b', question: CRITIQUE_Q },
          ],
        });
      }
      synthesisPrompt = messages.map((message) => message.content).join('\n\n');
      const brief =
        '## Executive Brief\nNo data on alpha.\n\n' +
        '## Evidence Matrix\n| Finding | Source(s) | Verified |\n| --- | --- | --- |\n\n' +
        '## Conflicts / Limitations\n- Alpha source banned by user.\n\n' +
        '<verified_claims>[]</verified_claims>';
      options.onDelta?.(brief);
      return brief;
    };
    const ban: SteeringSignal = {
      id: 'sig-ban-2',
      action: 'banDomain',
      domain: 'alpha-source.com',
      receivedAt: '2026-11-30T12:00:01.000Z',
    };
    await runDeepResearch({
      runId: 'run-banclaim-000001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: recordingCompleter,
      // First poll (pre-hop-1): nothing. Second poll (after hop 1 reads): ban alpha.
      pollSteering: async () => (polls++ === 1 ? [ban] : []),
      emit,
    });

    expect(synthesisPrompt).not.toContain('alpha-source.com');
    expect(synthesisPrompt).not.toContain('94 percent structural integrity');
    const verified = events.find((event) => event.type === 'verified_claims');
    if (verified?.type !== 'verified_claims') throw new Error('expected verified_claims event');
    expect(verified.claims.some((claim) => claim.sourceUrl.includes('alpha-source.com'))).toBe(false);
  });
});

describe('runDeepResearch — execution deadline', () => {
  it('stops before the first stage and reports the budget instead of completing', async () => {
    const { fetchMock, calls } = createFetchMock();
    const { events, emit } = collectEvents();
    const result = await runDeepResearch(
      makeOptions({
        runId: 'run-deadline-000001',
        fetchImpl: fetchMock,
        complete: briefCompleter,
        // The budget was already spent when the invocation started.
        executionDeadline: NOW(),
        emit,
      }),
    );

    expect(result.status).toBe('error');
    expect(result.aborted).toBe(true);
    expect(result.error?.code).toBe('research_deadline_exceeded');
    expect(result.error?.message).toBe(RESEARCH_DEADLINE_EXCEEDED_MESSAGE);
    // No search is spent and no brief is produced for a run that cannot finish.
    expect(calls.filter((call) => call.url === 'https://api.tavily.com/search')).toHaveLength(0);
    expect(events.map((event) => event.type)).not.toContain('complete');
    expect(result.markdown).toBe('');
  });

  it('keeps the sources already read when the budget expires mid-run', async () => {
    const { fetchMock } = createFetchMock();
    const events: DeepResearchEvent[] = [];
    const deadline = NOW() + 10 * 60_000;
    // The budget expires the moment hop 1 has actually read a page: the run has
    // real evidence in hand, but no time left to synthesize it.
    let expire = false;
    const result = await runDeepResearch(
      makeOptions({
        runId: 'run-deadline-000002',
        fetchImpl: fetchMock,
        complete: async (_messages, options) => {
          if (options.maxTokens > 300) throw new Error('synthesis must not run once the budget is spent');
          return '{}';
        },
        executionDeadline: deadline,
        now: () => (expire ? deadline : NOW()),
        emit: (event) => {
          events.push(event);
          if (event.type === 'source_read' && event.ok) expire = true;
        },
      }),
    );

    const types = events.map((event) => event.type);
    expect(types).not.toContain('complete');
    expect(types).not.toContain('delta');
    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('research_deadline_exceeded');
    // Evidence collected before the budget ran out is preserved, not erased.
    expect(result.sourcesRead).toBeGreaterThan(0);
    expect(result.sources.length).toBeGreaterThan(0);
  });

  it('runs to completion when the deadline is comfortably in the future', async () => {
    const { fetchMock } = createFetchMock();
    const { events, emit } = collectEvents();
    const result = await runDeepResearch(
      makeOptions({
        runId: 'run-deadline-000003',
        fetchImpl: fetchMock,
        complete: briefCompleter,
        executionDeadline: NOW() + 5 * 60_000,
        emit,
      }),
    );
    expect(result.status).toBe('complete');
    expect(events.at(-1)?.type).toBe('complete');
  });
});
