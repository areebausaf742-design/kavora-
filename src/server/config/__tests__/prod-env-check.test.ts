// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from '@/app/api/health/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import {
  evaluateProductionReadiness,
  MIN_OWNER_SECRET_LENGTH,
} from '@/server/config/prod-env-check';

const CANARY_OWNER_SECRET = 'canary-prod-owner-secret-value-9f8e7d6c5b4a3210';
const CANARY_SERVICE_ROLE_KEY = 'canary-supabase-service-role-secret-key-xyz987';
const CANARY_SUPABASE_URL = 'https://canary-internal-db-ref.supabase.co';
const CANARY_UPSTASH_URL = 'https://canary-internal-redis.upstash.io';
const CANARY_UPSTASH_TOKEN = 'canary-upstash-redis-secret-token-abc123';
/** Publishable Supabase anon key: safe in the browser, never a real secret. */
const CANARY_ANON_KEY = 'canary-public-anon-key-not-a-secret';

function validProductionEnv(overrides: Partial<NodeJS.ProcessEnv> = {}): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'production',
    KAVORA_OWNER_SECRET: CANARY_OWNER_SECRET,
    NEXT_PUBLIC_SUPABASE_URL: CANARY_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: CANARY_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: CANARY_SERVICE_ROLE_KEY,
    UPSTASH_REDIS_REST_URL: CANARY_UPSTASH_URL,
    UPSTASH_REDIS_REST_TOKEN: CANARY_UPSTASH_TOKEN,
    ...overrides,
  };
}

function healthRequest(clientIp = '198.51.100.42'): Request {
  return new Request('http://localhost/api/health', {
    method: 'GET',
    headers: {
      'x-real-ip': clientIp,
    },
  });
}

beforeEach(() => {
  resetRateLimitStore();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('evaluateProductionReadiness', () => {
  it('returns ready: true for a properly configured production env without leaking secrets or URLs', () => {
    const logSpy = vi.spyOn(console, 'log');
    const warnSpy = vi.spyOn(console, 'warn');
    const errorSpy = vi.spyOn(console, 'error');

    const report = evaluateProductionReadiness(validProductionEnv());

    expect(report).toEqual({
      ready: true,
      environment: 'production',
      subsystems: {
        ownerIdentity: true,
        persistence: true,
        verifiedAccounts: true,
        distributedRateLimit: true,
        ragServerSync: true,
        secretHygiene: true,
      },
      issues: [],
      warnings: ['RATE_LIMIT_FAIL_CLOSED_ACTIVE'],
    });

    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain(CANARY_OWNER_SECRET);
    expect(serialized).not.toContain(CANARY_SERVICE_ROLE_KEY);
    expect(serialized).not.toContain(CANARY_SUPABASE_URL);
    expect(serialized).not.toContain(CANARY_UPSTASH_URL);
    expect(serialized).not.toContain(CANARY_UPSTASH_TOKEN);

    expect(logSpy).not.toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('marks ready: false in production when KAVORA_OWNER_SECRET is missing, dev-default, or too short', () => {
    const missing = evaluateProductionReadiness(validProductionEnv({ KAVORA_OWNER_SECRET: '' }));
    expect(missing.ready).toBe(false);
    expect(missing.subsystems.ownerIdentity).toBe(false);
    expect(missing.issues).toContain('OWNER_SECRET_MISSING');

    const tooShortSecret = 'x'.repeat(MIN_OWNER_SECRET_LENGTH - 1);
    const shortReport = evaluateProductionReadiness(
      validProductionEnv({ KAVORA_OWNER_SECRET: tooShortSecret }),
    );
    expect(shortReport.ready).toBe(false);
    expect(shortReport.subsystems.ownerIdentity).toBe(false);
    expect(shortReport.issues).toContain('OWNER_SECRET_TOO_SHORT');
    expect(JSON.stringify(shortReport)).not.toContain(tooShortSecret);

    const devSecretReport = evaluateProductionReadiness(
      validProductionEnv({
        KAVORA_OWNER_SECRET: 'kavora-dev-owner-secret-not-for-production',
      }),
    );
    expect(devSecretReport.ready).toBe(false);
    expect(devSecretReport.subsystems.ownerIdentity).toBe(false);
    expect(devSecretReport.issues).toContain('OWNER_SECRET_INSECURE_DEV_DEFAULT');
  });

  it('marks ready: false in production when Supabase URL or SUPABASE_SERVICE_ROLE_KEY is missing', () => {
    const missingBoth = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_URL: undefined,
        SUPABASE_URL: undefined,
        SUPABASE_SERVICE_ROLE_KEY: undefined,
      }),
    );
    expect(missingBoth.ready).toBe(false);
    expect(missingBoth.subsystems.persistence).toBe(false);
    expect(missingBoth.issues).toContain('SUPABASE_URL_MISSING');
    expect(missingBoth.issues).toContain('SUPABASE_SERVICE_ROLE_KEY_MISSING');

    const anonOnly = evaluateProductionReadiness(
      validProductionEnv({
        SUPABASE_SERVICE_ROLE_KEY: undefined,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-anon-jwt-cannot-replace-service-role',
      }),
    );
    expect(anonOnly.ready).toBe(false);
    expect(anonOnly.subsystems.persistence).toBe(false);
    expect(anonOnly.issues).toContain('SUPABASE_SERVICE_ROLE_KEY_MISSING');
    expect(anonOnly.warnings).toContain('SUPABASE_ANON_KEY_CANNOT_REPLACE_SERVICE_ROLE');

    const invalidUrl = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_URL: 'not-a-valid-url',
      }),
    );
    expect(invalidUrl.ready).toBe(false);
    expect(invalidUrl.subsystems.persistence).toBe(false);
    expect(invalidUrl.issues).toContain('SUPABASE_URL_INVALID');

    const serverUrlFallback = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_URL: undefined,
        SUPABASE_URL: CANARY_SUPABASE_URL,
      }),
    );
    expect(serverUrlFallback.ready).toBe(true);
    expect(serverUrlFallback.subsystems.persistence).toBe(true);
  });

  it('triggers a critical secretHygiene failure when server secrets are exposed via NEXT_PUBLIC_*', () => {
    const exposedServiceRole = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: 'leaked-service-role-secret',
      }),
    );
    expect(exposedServiceRole.ready).toBe(false);
    expect(exposedServiceRole.subsystems.secretHygiene).toBe(false);
    expect(exposedServiceRole.issues).toContain(
      'SECRET_EXPOSED_NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
    );
    expect(JSON.stringify(exposedServiceRole)).not.toContain('leaked-service-role-secret');

    const exposedOwnerSecret = evaluateProductionReadiness({
      NODE_ENV: 'development',
      NEXT_PUBLIC_KAVORA_OWNER_SECRET: 'leaked-owner-secret',
    });
    expect(exposedOwnerSecret.ready).toBe(false);
    expect(exposedOwnerSecret.subsystems.secretHygiene).toBe(false);
    expect(exposedOwnerSecret.issues).toContain('SECRET_EXPOSED_NEXT_PUBLIC_KAVORA_OWNER_SECRET');

    const exposedUpstashToken = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_UPSTASH_REDIS_REST_TOKEN: 'leaked-upstash-token',
      }),
    );
    expect(exposedUpstashToken.ready).toBe(false);
    expect(exposedUpstashToken.subsystems.secretHygiene).toBe(false);
    expect(exposedUpstashToken.issues).toContain(
      'SECRET_EXPOSED_NEXT_PUBLIC_UPSTASH_REDIS_REST_TOKEN',
    );

    const duplicatedValue = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_ANON_KEY: CANARY_SERVICE_ROLE_KEY,
      }),
    );
    expect(duplicatedValue.ready).toBe(false);
    expect(duplicatedValue.subsystems.secretHygiene).toBe(false);
    expect(duplicatedValue.issues).toContain('SECRET_VALUE_DUPLICATED_IN_NEXT_PUBLIC_ENV');
  });

  it('fails readiness in production when RAG server sync is enabled without Supabase credentials and detects flag mismatch', () => {
    const ragWithoutSupabase = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_URL: undefined,
        SUPABASE_SERVICE_ROLE_KEY: undefined,
        KAVORA_MEMORY_SERVER_SYNC: 'true',
        NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC: 'true',
      }),
    );
    expect(ragWithoutSupabase.ready).toBe(false);
    expect(ragWithoutSupabase.subsystems.ragServerSync).toBe(false);
    expect(ragWithoutSupabase.issues).toContain('RAG_SERVER_SYNC_REQUIRES_SUPABASE');

    const ragMismatch = evaluateProductionReadiness(
      validProductionEnv({
        KAVORA_MEMORY_SERVER_SYNC: 'on',
        NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC: 'off',
      }),
    );
    expect(ragMismatch.subsystems.ragServerSync).toBe(false);
    expect(ragMismatch.warnings).toContain('RAG_SERVER_SYNC_ENV_MISMATCH');

    const ragAlignedAndReady = evaluateProductionReadiness(
      validProductionEnv({
        NEXT_PUBLIC_SUPABASE_ANON_KEY: CANARY_ANON_KEY,
        KAVORA_MEMORY_SERVER_SYNC: 'on',
        NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC: 'on',
      }),
    );
    expect(ragAlignedAndReady.ready).toBe(true);
    expect(ragAlignedAndReady.subsystems.ragServerSync).toBe(true);
    expect(ragAlignedAndReady.issues).toEqual([]);
    expect(ragAlignedAndReady.warnings).toEqual(['RATE_LIMIT_FAIL_CLOSED_ACTIVE']);
  });

  it('fails production readiness when Upstash Redis is unconfigured by default', () => {
    const withoutUpstash = evaluateProductionReadiness(
      validProductionEnv({
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
      }),
    );
    expect(withoutUpstash.ready).toBe(false);
    expect(withoutUpstash.subsystems.distributedRateLimit).toBe(false);
    expect(withoutUpstash.issues).toContain('RATE_LIMIT_FAIL_CLOSED_WITHOUT_REDIS');
    expect(withoutUpstash.warnings).not.toContain('RATE_LIMIT_IN_MEMORY_FALLBACK');
  });

  it('allows a deliberate production opt-out from fail-closed rate limiting', () => {
    const fallback = evaluateProductionReadiness(
      validProductionEnv({
        UPSTASH_REDIS_REST_URL: undefined,
        UPSTASH_REDIS_REST_TOKEN: undefined,
        KAVORA_RATE_LIMIT_FAIL_CLOSED: 'off',
      }),
    );
    expect(fallback.ready).toBe(true);
    expect(fallback.subsystems.distributedRateLimit).toBe(false);
    expect(fallback.warnings).toContain('RATE_LIMIT_IN_MEMORY_FALLBACK');
  });

  it('reports verified-account readiness without making it a hard production requirement', () => {
    const withoutAnonKey = evaluateProductionReadiness(
      validProductionEnv({ NEXT_PUBLIC_SUPABASE_ANON_KEY: undefined }),
    );
    expect(withoutAnonKey.ready).toBe(true);
    expect(withoutAnonKey.subsystems.verifiedAccounts).toBe(false);
    expect(withoutAnonKey.subsystems.persistence).toBe(true);
    expect(withoutAnonKey.warnings).toContain('SUPABASE_AUTH_ANON_KEY_MISSING');
    expect(withoutAnonKey.warnings).toContain('SUPABASE_AUTH_UNCONFIGURED');
    expect(withoutAnonKey.issues).toEqual([]);

    const withAnonKey = evaluateProductionReadiness(validProductionEnv());
    expect(withAnonKey.subsystems.verifiedAccounts).toBe(true);
    expect(JSON.stringify(withAnonKey)).not.toContain(CANARY_ANON_KEY);
  });

  it('allows optional services to be unconfigured in development and test environments', () => {
    const devReport = evaluateProductionReadiness({ NODE_ENV: 'development' });
    expect(devReport.ready).toBe(true);
    expect(devReport.environment).toBe('development');
    expect(devReport.issues).toEqual([]);
    expect(devReport.subsystems.secretHygiene).toBe(true);
  });
});

describe('GET /api/health', () => {
  it('returns 200 with Cache-Control: no-store and sanitized subsystem booleans when healthy in production', async () => {
    for (const [key, value] of Object.entries(validProductionEnv())) {
      vi.stubEnv(key, value ?? '');
    }
    const upstashFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ result: [1, 60_000] }));
    vi.stubGlobal('fetch', upstashFetch);

    const response = await GET(healthRequest('203.0.113.10'));
    expect(response.status).toBe(200);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(upstashFetch).toHaveBeenCalledTimes(1);

    const rawText = await response.text();
    expect(rawText).not.toContain(CANARY_OWNER_SECRET);
    expect(rawText).not.toContain(CANARY_SERVICE_ROLE_KEY);
    expect(rawText).not.toContain(CANARY_SUPABASE_URL);
    expect(rawText).not.toContain(CANARY_UPSTASH_URL);
    expect(rawText).not.toContain(CANARY_UPSTASH_TOKEN);

    const payload = JSON.parse(rawText) as {
      status: string;
      ready: boolean;
      environment: string;
      subsystems: Record<string, boolean>;
      issues: string[];
    };
    expect(payload.status).toBe('ok');
    expect(payload.ready).toBe(true);
    expect(payload.environment).toBe('production');
    expect(payload.subsystems).toEqual({
      ownerIdentity: true,
      persistence: true,
      verifiedAccounts: true,
      distributedRateLimit: true,
      ragServerSync: true,
      secretHygiene: true,
    });
    expect(payload.issues).toEqual([]);
  });

  it('returns 503 with Cache-Control: no-store in production when critical checks fail', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('KAVORA_OWNER_SECRET', '');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', '');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY', 'accidental-public-leak-value');

    const response = await GET(healthRequest('203.0.113.11'));
    expect(response.status).toBe(503);
    expect(response.headers.get('Cache-Control')).toBe('no-store');

    const rawText = await response.text();
    expect(rawText).not.toContain('accidental-public-leak-value');

    const payload = JSON.parse(rawText) as {
      status: string;
      ready: boolean;
      subsystems: Record<string, boolean>;
      issues: string[];
    };
    expect(payload.status).toBe('unavailable');
    expect(payload.ready).toBe(false);
    expect(payload.subsystems.ownerIdentity).toBe(false);
    expect(payload.subsystems.persistence).toBe(false);
    expect(payload.subsystems.secretHygiene).toBe(false);
    expect(payload.issues).toContain('OWNER_SECRET_MISSING');
    expect(payload.issues).toContain('SUPABASE_URL_MISSING');
    expect(payload.issues).toContain('SUPABASE_SERVICE_ROLE_KEY_MISSING');
    expect(payload.issues).toContain('SECRET_EXPOSED_NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY');
  });

  it('rate-limits abusive client IPs with 429 while allowing independent client IPs', async () => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');

    for (let i = 0; i < 30; i += 1) {
      const ok = await GET(healthRequest('198.51.100.99'));
      expect(ok.status).toBe(200);
    }

    const throttled = await GET(healthRequest('198.51.100.99'));
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get('Cache-Control')).toBe('no-store');
    expect(Number(throttled.headers.get('Retry-After'))).toBeGreaterThan(0);

    const otherIp = await GET(healthRequest('198.51.100.100'));
    expect(otherIp.status).toBe(200);
  });
});
