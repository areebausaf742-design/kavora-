import { MODEL_PROFILES } from '@/config/persona';
import { getEngineMode, resolveProviderConnection } from '@/lib/ai/engine';
import { isBuiltInLiveEnabled, providers, type Provider } from '@/lib/ai/provider-client';
import {
  checkRateLimit,
  checkRateLimitAsync,
  getClientKey,
  isServerProvidersEnabled,
  withRateLimitHeaders,
  type RateLimitResult,
} from '@/lib/ai/rate-limit';
import { evaluateProductionReadiness } from '@/server/config/prod-env-check';
import pkg from '../../../../package.json';

function getVersion(): string {
  return typeof pkg.version === 'string' && pkg.version ? pkg.version : 'dev';
}

function getBuild(): string {
  const sha =
    process.env.VERCEL_GIT_COMMIT_SHA?.trim() ||
    process.env.GIT_COMMIT_SHA?.trim() ||
    process.env.COMMIT_SHA?.trim() ||
    process.env.KAVORA_BUILD_SHA?.trim() ||
    '';
  return sha ? sha.slice(0, 7) : 'dev';
}

async function checkDatabase(): Promise<{ ok: boolean }> {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    '';
  if (!url || !key) return { ok: false };
  try {
    const response = await fetch(`${url}/rest/v1/user_settings?select=owner_id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    return { ok: response.ok };
  } catch {
    return { ok: false };
  }
}

async function checkProvider(): Promise<{ ok: boolean; provider: string }> {
  const connection = resolveProviderConnection('kavora');
  if (!connection) return { ok: false, provider: 'none' };
  try {
    const headers: Record<string, string> =
      connection.provider === 'gemini'
        ? { 'x-goog-api-key': connection.apiKey }
        : connection.provider === 'anthropic'
          ? { 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' }
          : { Authorization: `Bearer ${connection.apiKey}` };
    const response = await fetch(
      `${providers[connection.provider].base}/models/${encodeURIComponent(connection.model)}`,
      {
        method: 'GET',
        headers,
        cache: 'no-store',
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      },
    );
    await response.body?.cancel();
    return { ok: response.ok, provider: connection.provider };
  } catch {
    return { ok: false, provider: connection.provider };
  }
}

async function buildProbeResponse(): Promise<Response> {
  const connection = resolveProviderConnection('kavora');
  const configuredPrimary = process.env.KAVORA_PRIMARY_PROVIDER?.trim();
  const fallbackProvider: Provider =
    configuredPrimary && Object.hasOwn(providers, configuredPrimary)
      ? (configuredPrimary as Provider)
      : process.env.GEMINI_API_KEY?.trim()
        ? 'gemini'
        : ((Object.keys(providers) as Provider[]).find((candidate) =>
            Boolean(process.env[providers[candidate].env]?.trim()),
          ) ?? 'gemini');
  const provider = connection?.provider ?? fallbackProvider;
  const model = connection?.model ?? providers[provider].models[0];
  let status: 'ok' | 'auth' | 'model_not_found' | 'quota' | 'network' = 'network';

  if (connection) {
    try {
      const headers: Record<string, string> =
        provider === 'gemini'
          ? { 'x-goog-api-key': connection.apiKey }
          : provider === 'anthropic'
            ? { 'x-api-key': connection.apiKey, 'anthropic-version': '2023-06-01' }
            : { Authorization: `Bearer ${connection.apiKey}` };
      const response = await fetch(
        `${providers[connection.provider].base}/models/${encodeURIComponent(connection.model)}`,
        {
          method: 'GET',
          headers,
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        },
      );
      status = response.ok
        ? 'ok'
        : response.status === 401 || response.status === 403
          ? 'auth'
          : response.status === 404
            ? 'model_not_found'
            : response.status === 429
              ? 'quota'
              : 'network';
      await response.body?.cancel();
    } catch {
      status = 'network';
    }
  }

  return Response.json(
    { provider, model, keyPresent: Boolean(connection), status },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}

function isAuthorizedProbe(request: Request): boolean {
  if (new URL(request.url).searchParams.get('probe') !== '1') return false;
  const expected = process.env.KAVORA_OWNER_SECRET;
  const supplied = request.headers.get('x-kavora-owner');
  return Boolean(expected && supplied && supplied === expected);
}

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

function buildHealthResponse(
  rate: RateLimitResult,
  checks?: { db: { ok: boolean }; provider: { ok: boolean; provider: string } },
): Response {
  const readiness = evaluateProductionReadiness(process.env);
  const httpStatus = readiness.ready ? 200 : 503;
  const headers = new Headers({
    'Cache-Control': 'no-store',
  });
  withRateLimitHeaders(headers, rate);
  // Opt-in debug aid: booleans only, never key values or key text.
  const lanes =
    process.env.KAVORA_DEBUG_HEALTH === 'on'
      ? {
          gemini: Boolean(process.env.GEMINI_API_KEY?.trim()),
          groq: Boolean(process.env.GROQ_API_KEY?.trim()),
          openai: Boolean(process.env.OPENAI_API_KEY?.trim()),
          anthropic: Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
          openrouter: Boolean(process.env.OPENROUTER_API_KEY?.trim()),
          tavily:
            Boolean(process.env.TAVILY_SEARCH_API_KEY?.trim()) ||
            Boolean(process.env.TAVILY_API_KEY?.trim()),
          builtIn: isBuiltInLiveEnabled(),
          serverProviders: isServerProvidersEnabled(),
        }
      : null;

  return Response.json(
    {
      status: readiness.ready ? 'ok' : 'unavailable',
      ready: readiness.ready,
      environment: readiness.environment,
      version: getVersion(),
      build: getBuild(),
      ...(checks ? { db: checks.db, provider: checks.provider } : {}),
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
      ...(lanes ? { lanes } : {}),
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
      if (isAuthorizedProbe(request)) return await buildProbeResponse();
      const [db, provider] = await Promise.all([checkDatabase(), checkProvider()]);
      return buildHealthResponse(rate, { db, provider });
    } catch {
      return buildFallbackErrorResponse();
    }
  })();
}
