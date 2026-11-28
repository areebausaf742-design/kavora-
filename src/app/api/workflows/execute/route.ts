import {
  runWorkflow,
  validateWorkflow,
  WorkflowValidationError,
  MAX_WORKFLOW_STEPS,
  MAX_WORKFLOW_STEPS_ANONYMOUS,
  MAX_LIVE_WORKFLOW_STEPS,
} from '@/server/orchestrator/dag-runner';
import { CircuitOpenError, TokenBudgetError } from '@/server/orchestrator/resilience';
import {
  ConcurrencyGuard,
  concurrencyLimitResponse,
  contentLengthExceeds,
  createRateLimiter,
  getClientKey,
  payloadTooLargeResponse,
  rateLimitResponse,
  readJsonBody,
} from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export const WORKFLOW_MAX_BODY_BYTES = 128_000;
/** Stricter than chat (30/min): workflows can fan out to many provider calls. */
export const workflowRateLimiter = createRateLimiter({
  limit: 10,
  windowMs: 60_000,
  prefix: 'workflows',
});
/** Daily per-caller request budget (request-count based). */
export const workflowDailyLimiter = createRateLimiter({
  limit: 100,
  windowMs: 24 * 60 * 60 * 1000,
  prefix: 'workflows:daily',
});
export const workflowConcurrencyGuard = new ConcurrencyGuard(2);

export function resetWorkflowGuards(): void {
  workflowRateLimiter.reset();
  workflowDailyLimiter.reset();
  workflowConcurrencyGuard.reset();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasByokKey(request: Request, payload: unknown): boolean {
  if (request.headers.get('x-kavora-api-key')?.trim()) return true;
  if (!isRecord(payload)) return false;
  if (typeof payload.apiKey === 'string' && payload.apiKey) return true;
  if (isRecord(payload.options) && typeof payload.options.apiKey === 'string' && payload.options.apiKey)
    return true;
  if (Array.isArray(payload.steps)) {
    return payload.steps.some(
      (step) => isRecord(step) && typeof step.apiKey === 'string' && Boolean(step.apiKey),
    );
  }
  return false;
}

async function executePost(request: Request): Promise<Response> {
  const clientKey = getClientKey(request);

  // 413 before parsing: declared size first, then the rate limiter.
  if (contentLengthExceeds(request, WORKFLOW_MAX_BODY_BYTES)) {
    return payloadTooLargeResponse();
  }

  const rateLimit = await workflowRateLimiter.checkAsync(clientKey);
  if (!rateLimit.allowed) {
    return rateLimitResponse(rateLimit, 'Too many workflow requests. Please try again later.');
  }

  const dailyLimit = await workflowDailyLimiter.checkAsync(clientKey);
  if (!dailyLimit.allowed) {
    return rateLimitResponse(dailyLimit, 'Daily workflow budget exceeded. Please try again tomorrow.');
  }

  if (!workflowConcurrencyGuard.tryAcquire(clientKey)) {
    return concurrencyLimitResponse('Too many concurrent workflow executions for this caller.');
  }

  try {
    const parsed = await readJsonBody(request, WORKFLOW_MAX_BODY_BYTES);
    if (!parsed.ok) {
      return parsed.status === 413
        ? payloadTooLargeResponse()
        : Response.json({ error: 'Invalid JSON' }, { status: 400 });
    }

    const byok = hasByokKey(request, parsed.value);
    const workflow = validateWorkflow(parsed.value, {
      maxSteps: byok ? MAX_WORKFLOW_STEPS : MAX_WORKFLOW_STEPS_ANONYMOUS,
      maxLiveSteps: MAX_LIVE_WORKFLOW_STEPS,
    });

    const result = await runWorkflow(workflow, { signal: request.signal });
    // A client can render this dependency graph without parsing prompts or output.
    const graph = {
      nodes: workflow.steps.map(({ id, provider }) => ({ id, provider })),
      edges: workflow.steps.flatMap(({ id, dependsOn }) =>
        dependsOn.map((source) => ({ source, target: id })),
      ),
    };
    return Response.json({ ...result, graph }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const status =
      error instanceof WorkflowValidationError
        ? 400
        : error instanceof TokenBudgetError
          ? 422
          : error instanceof CircuitOpenError
            ? 503
            : request.signal.aborted
              ? 499
              : 502;
    const message =
      error instanceof WorkflowValidationError ||
      error instanceof TokenBudgetError ||
      error instanceof CircuitOpenError
        ? error.message
        : 'Workflow execution failed';
    return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
  } finally {
    workflowConcurrencyGuard.release(clientKey);
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    const response = await executePost(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    return Response.json(
      { error: 'Workflow execution failed' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
