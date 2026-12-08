// @vitest-environment node
/**
 * Route configuration contract for `/api/research`.
 *
 * The bug this pins: the Deep Research route declared no route-segment
 * configuration at all. It streams a multi-hop pipeline (searches, page reads,
 * synthesis) that routinely outlives a short platform default, so a deployment
 * could kill the invocation mid-stream. The route must therefore:
 *
 *   1. declare the same Node.js runtime and dynamic rendering as `/api/chat`,
 *   2. declare a `maxDuration` the deployment platform actually supports, and
 *   3. keep its own execution budget derived from that limit, so the pipeline
 *      stops *before* the platform does and reports an honest error.
 */
import { describe, expect, it } from 'vitest';
import * as researchRoute from '@/app/api/research/route';
import * as chatRoute from '@/app/api/chat/route';
import {
  DEEP_RESEARCH_DEADLINE_RESERVE_MS,
  DEEP_RESEARCH_EXECUTION_LIMIT_MS,
  DEEP_RESEARCH_ROUTE_BUDGET_MS,
  DeepResearchDeadlineError,
} from '@/app/api/research/route';

/**
 * Highest value Vercel supports for a Node.js function on every plan:
 * Hobby is 300 s default and maximum; Pro/Enterprise default to 300 s and can
 * opt in to 800 s (1 800 s in beta) per function.
 * https://vercel.com/docs/functions/limitations#max-duration
 * Allowing more here would be a silently ignored claim, not a longer run.
 */
const VERCEL_MAX_SUPPORTED_DURATION_S = 300;

/**
 * Values Vercel accepts but silently clamps on a plan that does not support
 * them (Hobby tops out at 300 s). The route must not rely on those numbers.
 */
const PLAN_SPECIFIC_DURATIONS_S = [800, 1_800];

describe('/api/research route segment configuration', () => {
  it('declares the Node.js runtime and dynamic rendering like /api/chat', () => {
    expect(researchRoute.runtime).toBe('nodejs');
    expect(researchRoute.dynamic).toBe('force-dynamic');
    // Same shape as the chat route, so the two never drift apart.
    expect(researchRoute.runtime).toBe(chatRoute.runtime);
    expect(researchRoute.dynamic).toBe(chatRoute.dynamic);
  });

  it('declares a maxDuration that any deployment plan can honour', () => {
    const maxDuration: unknown = researchRoute.maxDuration;
    expect(typeof maxDuration).toBe('number');
    expect(Number.isInteger(maxDuration)).toBe(true);
    expect(maxDuration).toBeGreaterThan(0);
    expect(maxDuration).toBeLessThanOrEqual(VERCEL_MAX_SUPPORTED_DURATION_S);

    // A plan-specific ceiling would be silently clamped on Hobby. Whatever value
    // is declared must be supported by the plan that is actually deployed.
    expect(PLAN_SPECIFIC_DURATIONS_S).not.toContain(maxDuration);
  });

  it('keeps Deep Research and chat within the shared Vercel execution ceiling', () => {
    // Both long-running streams use the platform maximum; Deep Research still
    // enforces its own smaller internal budget to report a clean terminal event.
    expect(chatRoute.maxDuration).toBe(VERCEL_MAX_SUPPORTED_DURATION_S);
    expect(researchRoute.maxDuration).toBe(VERCEL_MAX_SUPPORTED_DURATION_S);
  });

  it('stops the pipeline inside its own budget, before the platform terminates it', () => {
    expect(DEEP_RESEARCH_ROUTE_BUDGET_MS).toBe(researchRoute.maxDuration * 1_000);
    expect(DEEP_RESEARCH_DEADLINE_RESERVE_MS).toBeGreaterThan(0);
    expect(DEEP_RESEARCH_EXECUTION_LIMIT_MS).toBe(
      DEEP_RESEARCH_ROUTE_BUDGET_MS - DEEP_RESEARCH_DEADLINE_RESERVE_MS,
    );
    // The reserve must be the smaller part of the budget: it exists to write a
    // last honest frame, not to shorten the run.
    expect(DEEP_RESEARCH_EXECUTION_LIMIT_MS).toBeGreaterThan(DEEP_RESEARCH_DEADLINE_RESERVE_MS);
  });

  it('keeps the deadline message honest and the deadline error identifiable', () => {
    expect(researchRoute.DEEP_RESEARCH_DEADLINE_MESSAGE).toMatch(/execution budget/i);
    expect(researchRoute.DEEP_RESEARCH_DEADLINE_MESSAGE).not.toMatch(/complete|finished report/i);
    const error = new DeepResearchDeadlineError();
    expect(error.name).toBe('DeepResearchDeadlineError');
    expect(error.message).toBe(researchRoute.DEEP_RESEARCH_DEADLINE_MESSAGE);
    expect(error).toBeInstanceOf(Error);
  });

  it('keeps the standard research route intact (no rewrite of the engine)', () => {
    // Guard rails retained from the existing route contract.
    expect(typeof researchRoute.POST).toBe('function');
    expect(researchRoute.RESEARCH_MAX_BODY_BYTES).toBe(256_000);
    expect(researchRoute.DEEP_RESEARCH_MIN_QUERY_LENGTH).toBe(12);
    expect(researchRoute.DEEP_RESEARCH_MAX_QUERY_LENGTH).toBe(4_000);
    expect(typeof researchRoute.resetResearchGuards).toBe('function');
    expect(typeof researchRoute.deepResearchRateLimiter.checkAsync).toBe('function');
  });
});
