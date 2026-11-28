import { MODEL_PROFILES } from '@/config/persona';
import { getEngineMode } from '@/lib/ai/engine';
import {
  checkRateLimit,
  checkRateLimitAsync,
  getClientKey,
  withRateLimitHeaders,
  type RateLimitResult,
} from '@/lib/ai/rate-limit';
import { evaluateProductionReadiness } from '@/server/config/prod-env-check';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function buildRateLimitedResponse(rate: RateLimitResult): Response {
  const headers = new Headers({
    'Cache-Control': 'no-store',
    'Retry-After': String(Math.max(1, Math.ceil(rate.retryAfterMs / 1000))),
  });
  withRateLimitHeaders(headers, rate);
  return Response.json(
    {
      status: 'rate_limited',
      ready: false,
      error: {
        code: 'RATE_LIMITED',
        message:
          'Too many health check requests. Please try again after the rate-limit window resets.',
      },
    },
    { status: 429, headers },
  );
}

function buildHealthResponse(rate: RateLimitResult): Response {
  const readiness = evaluateProductionReadiness(process.env);
  const httpStatus = readiness.ready ? 200 : 503;
  const headers = new Headers({
    'Cache-Control': 'no-store',
  });
  withRateLimitHeaders(headers, rate);

  return Response.json(
    {
      status: readiness.ready ? 'ok' : 'unavailable',
      ready: readiness.ready,
      environment: readiness.environment,
      subsystems: {
        ownerIdentity: Boolean(readiness.subsystems.ownerIdentity),
        persistence: Boolean(readiness.subsystems.persistence),
        distributedRateLimit: Boolean(readiness.subsystems.distributedRateLimit),
        ragServerSync: Boolean(readiness.subsystems.ragServerSync),
        secretHygiene: Boolean(readiness.subsystems.secretHygiene),
      },
      issues: readiness.issues,
      warnings: readiness.warnings,
      mode: getEngineMode(),
      models: Object.values(MODEL_PROFILES),
    },
    { status: httpStatus, headers },
  );
}

function buildFallbackErrorResponse(): Response {
  return Response.json(
    {
      status: 'unavailable',
      ready: false,
      issues: ['HEALTH_CHECK_ERROR'],
    },
    {
      status: 503,
      headers: { 'Cache-Control': 'no-store' },
    },
  );
}

export function GET(): Response;
export function GET(request: Request): Promise<Response>;
export function GET(request?: Request): Response | Promise<Response> {
  if (!request) {
    try {
      const rate = checkRateLimit('health:anonymous');
      if (!rate.allowed) return buildRateLimitedResponse(rate);
      return buildHealthResponse(rate);
    } catch {
      return buildFallbackErrorResponse();
    }
  }

  return (async (): Promise<Response> => {
    try {
      const clientIp = getClientKey(request);
      const rate = await checkRateLimitAsync(`health:${clientIp}`);
      if (!rate.allowed) return buildRateLimitedResponse(rate);
      return buildHealthResponse(rate);
    } catch {
      return buildFallbackErrorResponse();
    }
  })();
}
