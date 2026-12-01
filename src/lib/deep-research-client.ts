/**
 * Client helpers for Multi-Hop Deep Research: steering calls against
 * `/api/research/[runId]/steer` and display formatting for claim badges.
 * Wire-event validation lives in `@/types/deep-research` (sanitizeDeepResearchEvent).
 */
import type { SteeringActionType } from '@/types/deep-research';

export interface SteerRequest {
  action: SteeringActionType;
  domain?: string;
  hint?: string;
  subQueryId?: string;
}

export type SteerResult = { ok: true } | { ok: false; message: string };

export const STEERING_ERROR_MESSAGES = {
  generic: 'Steering was not accepted. Please try again.',
  notFound: 'That research run is no longer active.',
  rateLimited: 'Too many steering actions. Please wait a moment.',
  invalid: 'That steering action is not valid.',
} as const;

/**
 * Queue a steering action for an in-flight run. Best-effort by design: the run
 * polls the queue at hop boundaries, and a failed steer never breaks the stream.
 */
export async function steerResearchRun(
  runId: string,
  request: SteerRequest,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<SteerResult> {
  if (typeof fetchImpl !== 'function' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(runId)) {
    return { ok: false, message: STEERING_ERROR_MESSAGES.notFound };
  }
  let response: Response;
  try {
    response = await fetchImpl(`/api/research/${encodeURIComponent(runId)}/steer`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(request),
      cache: 'no-store',
    });
  } catch {
    return { ok: false, message: STEERING_ERROR_MESSAGES.generic };
  }
  if (response.ok) return { ok: true };
  if (response.status === 404) return { ok: false, message: STEERING_ERROR_MESSAGES.notFound };
  if (response.status === 429) return { ok: false, message: STEERING_ERROR_MESSAGES.rateLimited };
  if (response.status === 400) return { ok: false, message: STEERING_ERROR_MESSAGES.invalid };
  return { ok: false, message: STEERING_ERROR_MESSAGES.generic };
}

export const DEEP_RESEARCH_STATUS_LABELS: Readonly<Record<string, string>> = {
  planning: 'Planning',
  running: 'Researching',
  verifying: 'Verifying claims',
  synthesizing: 'Writing brief',
  complete: 'Complete',
  partial: 'Incomplete brief',
  error: 'Interrupted',
};
