// @vitest-environment node
/**
 * Regression suite for the "search activity but no research report" failure.
 *
 * The engine used to label a run `complete` whenever the model call returned,
 * regardless of whether the brief was empty, truncated at the output cap, or cut
 * off by a provider failure. These tests pin the honest contract:
 *   - a real, source-supported brief is `complete`;
 *   - an empty completion is `error` with the sources preserved;
 *   - a brief cut off at the provider's output cap is `partial`, never `complete`;
 *   - a provider that starts streaming then dies keeps the partial text as `error`;
 *   - an aborted run is never reported as a finished report;
 *   - long synthesis stays alive with progress frames.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEEP_RESEARCH_SYNTHESIS_MAX_TOKENS,
  hasBriefSubstance,
  runDeepResearch,
  type DeepResearchComplete,
} from '@/server/research/deep-research-engine';
import {
  RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE,
  RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE,
  type DeepResearchEvent,
} from '@/types/deep-research';

beforeEach(() => {
  vi.stubEnv('TAVILY_SEARCH_API_KEY', 'tvly-test-key-9999');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const PUBLIC_LOOKUP = async () => ['93.184.216.34'];
const NOW = () => Date.parse('2026-11-30T12:00:00.000Z');
const QUERY = 'container homes durability in coastal regions';

const ALPHA_TEXT =
  'Alpha Systems field review of container homes in coastal regions. ' +
  'After nine years of oceanfront exposure, galvanized containers retained 94 percent structural integrity. ' +
  'Corrosion was concentrated at cut edges and welds, which required sealed treatment at install.';
const BETA_TEXT =
  'Beta Lab retest challenges the container-home durability story. ' +
  'Their 2026 chamber study measured section loss in salt-spray conditions after five simulated years. ' +
  'The authors recommend rejecting units without certified coating documentation for coastal projects.';

function onePageResponse(query: string): Response {
  return new Response(
    JSON.stringify({
      query,
      results: [
        {
          title: 'Alpha Systems field review',
          url: 'https://alpha-source.com/field-review',
          content: 'Field data on coastal containers.',
          raw_content: ALPHA_TEXT,
        },
        {
          title: 'Beta Lab retest',
          url: 'https://beta-lab.org/retest',
          content: 'Independent retest challenges the field review.',
          raw_content: BETA_TEXT,
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

/** Tavily answers with hits; page reads fail so the provider raw_content is used. */
function failingPageFetchMock(): typeof fetch {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input);
    if (url === 'https://api.tavily.com/search') {
      const body = JSON.parse(String(init?.body ?? '{}')) as { query?: string };
      return onePageResponse(body.query ?? '');
    }
    return new Response('unavailable', { status: 503 });
  }) as unknown as typeof fetch;
}

function collectEvents(): { events: DeepResearchEvent[]; emit: (event: DeepResearchEvent) => void } {
  const events: DeepResearchEvent[] = [];
  return { events, emit: (event) => events.push(event) };
}

const GOOD_BRIEF =
  '## Executive Brief\n' +
  'Certified coating and sealed cut edges decide whether a coastal container home survives. ' +
  'A field review reports 94 percent retained structural integrity after nine years, while a chamber retest finds ' +
  'section loss within five simulated years. [1][2]\n\n' +
  '## Sub-question Answers\n' +
  '1. (sq-evidence) The field review measured 94 percent structural integrity after nine years of oceanfront exposure. [1]\n' +
  '2. (sq-critique) The chamber retest measured section loss after five simulated years and recommends rejecting units ' +
  'without certified coating documentation. [2]\n\n' +
  '## Key Findings\n' +
  '- Galvanized containers retained 94 percent structural integrity in the field review. [1]\n' +
  '- Salt-spray chambers showed section loss within five simulated years. [2]\n\n' +
  '## Evidence Matrix\n' +
  '| Finding | Source(s) | Verified |\n| --- | --- | --- |\n| 94% retained integrity | [1] | Contested |\n\n' +
  '## Conflicts / Limitations\n' +
  '- The nine-year field review and the five-year chamber retest disagree on durability horizons. [1][2]\n\n';

/** Completer that answers the planning call with junk and the brief with `brief`. */
function briefCompleter(brief: string, hooks: {
  finish?: (reason: 'length' | 'stop' | 'other') => void;
  beforeFinish?: () => void;
} = {}): DeepResearchComplete {
  return async (messages, options) => {
    if (options.maxTokens <= 300) return '{}';
    void messages;
    hooks.beforeFinish?.();
    if (options.onDelta) {
      // Stream in two chunks so the marker filter runs like a real provider.
      const split = Math.max(1, Math.floor(brief.length / 2));
      options.onDelta(brief.slice(0, split));
      options.onDelta(brief.slice(split));
    }
    options.onFinish?.(hooks.finish ? 'stop' : 'stop');
    return brief;
  };
}

describe('deep research final synthesis — success', () => {
  it('completes only after a substantive, cited brief and emits progress heartbeats first', async () => {
    const { events, emit } = collectEvents();
    const result = await runDeepResearch({
      runId: 'run-complete-0000001',
      query: QUERY,
      fetchImpl: failingPageFetchMock(),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: briefCompleter(`${GOOD_BRIEF}<verified_claims>[]</verified_claims>`),
      emit,
    });

    expect(result.status).toBe('complete');
    expect(result.error).toBeUndefined();
    expect(result.markdown).toContain('## Executive Brief');
    expect(result.markdown).toContain('## Sub-question Answers');
    expect(result.markdown).not.toContain('<verified_claims>');
    expect(result.sources.length).toBeGreaterThanOrEqual(2);

    // The completion event is last and carries no `incomplete` flag.
    const complete = events.find((event) => event.type === 'complete');
    expect(complete).toBeDefined();
    if (complete?.type !== 'complete') throw new Error('expected a complete event');
    expect(complete.incomplete).toBeUndefined();
    expect(events.at(-1)?.type).toBe('complete');

    // Progress frames exist and never replace deltas: the panel shows a stage,
    // the stream still ends with real brief text.
    expect(events.some((event) => event.type === 'progress')).toBe(true);
    const deltas = events.filter((event) => event.type === 'delta');
    expect(deltas.length).toBeGreaterThan(0);
  }, 15_000);

  it('labels every evidence source with its tier so the model can weigh quality', async () => {
    const { emit } = collectEvents();
    let synthesisPrompt = '';
    const recording: DeepResearchComplete = async (messages, options) => {
      if (options.maxTokens <= 300) return '{}';
      synthesisPrompt = messages.map((message) => message.content).join('\n\n');
      options.onDelta?.(`${GOOD_BRIEF}<verified_claims>[]</verified_claims>`);
      return `${GOOD_BRIEF}<verified_claims>[]</verified_claims>`;
    };
    await runDeepResearch({
      runId: 'run-tiers-000000001',
      query: QUERY,
      fetchImpl: failingPageFetchMock(),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: recording,
      emit,
    });
    expect(synthesisPrompt).toMatch(/Tier: (unknown|government|university|academic|official-docs|official-institution|weak-secondary)/);
    // Every cited source in the prompt has extractable text behind it.
    expect(synthesisPrompt).toContain('structural integrity');
  }, 15_000);
});

describe('deep research final synthesis — failure states', () => {
  it('returns error (never complete) when the model writes nothing, keeping sources', async () => {
    const { events, emit } = collectEvents();
    const emptyCompleter: DeepResearchComplete = async (_messages, options) => {
      if (options.maxTokens <= 300) return '{}';
      return '   ';
    };
    const result = await runDeepResearch({
      runId: 'run-empty-000000001',
      query: QUERY,
      fetchImpl: failingPageFetchMock(),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: emptyCompleter,
      emit,
    });

    expect(result.status).toBe('error');
    expect(result.error?.message).toBe(RESEARCH_SYNTHESIS_UNAVAILABLE_MESSAGE);
    expect(events.some((event) => event.type === 'complete')).toBe(false);
    const error = events.find((event) => event.type === 'error');
    expect(error).toBeDefined();
    // Sources survive the failure so the run is not a dead end.
    expect(result.sources.length).toBeGreaterThanOrEqual(2);
  }, 15_000);

  it('flags a brief cut off at the output cap as partial, not complete', async () => {
    const { events, emit } = collectEvents();
    const truncatedBrief = GOOD_BRIEF.slice(0, GOOD_BRIEF.indexOf('## Evidence Matrix'));
    const completer: DeepResearchComplete = async (_messages, options) => {
      if (options.maxTokens <= 300) return '{}';
      options.onDelta?.(truncatedBrief);
      options.onFinish?.('length');
      return truncatedBrief;
    };
    const result = await runDeepResearch({
      runId: 'run-truncated-000001',
      query: QUERY,
      fetchImpl: failingPageFetchMock(),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: completer,
      emit,
    });

    expect(result.status).toBe('partial');
    expect(result.error?.code).toBe('synthesis_truncated');
    // The partial brief is still delivered, honestly labelled.
    expect(result.markdown).toContain('## Executive Brief');
    const complete = events.find((event) => event.type === 'complete');
    if (complete?.type !== 'complete') throw new Error('expected a terminal event');
    expect(complete.incomplete).toBe(true);
  }, 15_000);

  it('keeps the half-written brief when the provider dies mid-stream, as error not complete', async () => {
    const { events, emit } = collectEvents();
    const partial = GOOD_BRIEF.slice(0, GOOD_BRIEF.indexOf('## Evidence Matrix'));
    const dyingCompleter: DeepResearchComplete = async (_messages, options) => {
      if (options.maxTokens <= 300) return '{}';
      options.onDelta?.(partial);
      throw Object.assign(new Error('provider dropped the connection'), { kind: 'network_error' });
    };
    const result = await runDeepResearch({
      runId: 'run-died-0000000001',
      query: QUERY,
      fetchImpl: failingPageFetchMock(),
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: dyingCompleter,
      emit,
    });

    expect(result.status).toBe('error');
    expect(result.error?.message).toBe(RESEARCH_SYNTHESIS_INTERRUPTED_MESSAGE);
    expect(result.markdown).toContain('## Executive Brief');
    expect(events.some((event) => event.type === 'complete')).toBe(false);
    expect(result.sources.length).toBeGreaterThanOrEqual(2);
  }, 15_000);

  it('reports no_usable_sources instead of asking the model to invent a brief', async () => {
    const { events, emit } = collectEvents();
    const fetchMock = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url === 'https://api.tavily.com/search') {
        return new Response(JSON.stringify({ results: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('gone', { status: 404 });
    });
    let synthesisCalls = 0;
    const completer: DeepResearchComplete = async (_messages, options) => {
      if (options.maxTokens <= 300) return '{}';
      synthesisCalls += 1;
      return GOOD_BRIEF;
    };
    const result = await runDeepResearch({
      runId: 'run-nosources-00001',
      query: QUERY,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: completer,
      emit,
    });

    expect(result.status).toBe('error');
    expect(result.error?.code).toBe('no_usable_sources');
    expect(synthesisCalls).toBe(0);
    expect(result.sources).toHaveLength(0);
    expect(events.some((event) => event.type === 'complete')).toBe(false);
  }, 15_000);

  it('never reports an aborted run as complete', async () => {
    const { emit } = collectEvents();
    const controller = new AbortController();
    const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
      const url = String(input);
      if (url === 'https://api.tavily.com/search') {
        controller.abort();
        return onePageResponse('q');
      }
      void init;
      return new Response('gone', { status: 503 });
    });
    const result = await runDeepResearch({
      runId: 'run-abortmid-000001',
      query: QUERY,
      signal: controller.signal,
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: NOW,
      complete: briefCompleter(GOOD_BRIEF),
      emit,
    });
    expect(result.aborted).toBe(true);
    expect(result.status).toBe('error');
    expect(result.markdown).toBe('');
  }, 15_000);
});

describe('hasBriefSubstance', () => {
  it('rejects one-line stubs and accepts structured, cited briefs', () => {
    expect(hasBriefSubstance('Here is a summary. [1]')).toBe(false);
    expect(hasBriefSubstance(GOOD_BRIEF)).toBe(true);
  });
});

describe('synthesis output budget', () => {
  it('requests enough output tokens for a multi-section cited brief', () => {
    // The previous 1 600-token cap routinely cut briefs off mid-structure.
    expect(DEEP_RESEARCH_SYNTHESIS_MAX_TOKENS).toBeGreaterThanOrEqual(3_000);
  });
});
