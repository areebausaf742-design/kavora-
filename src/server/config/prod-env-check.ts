/**
 * Programmatic Production Environment & Secret Leak Validator.
 *
 * Pure diagnostic evaluator that inspects environment configuration across
 * owner identity signing, Supabase/PostgREST persistence, Upstash distributed
 * rate limiting, RAG server sync flags, and NEXT_PUBLIC_* secret hygiene.
 *
 * Security invariant: This module NEVER logs, echoes, or returns raw
 * environment variable values, secrets, tokens, or internal URLs. Every issue
 * and warning emitted is a static, non-sensitive diagnostic code.
 */

import { isSecureSupabaseUrl } from '../supabase/url-policy.ts';

export const MIN_OWNER_SECRET_LENGTH = 32;

const KNOWN_INSECURE_DEV_OWNER_SECRET = 'kavora-dev-owner-secret-not-for-production';

const FORBIDDEN_PUBLIC_SECRET_MAP = {
  NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
  NEXT_PUBLIC_KAVORA_OWNER_SECRET: 'SECRET_EXPOSED_NEXT_PUBLIC_KAVORA_OWNER_SECRET',
  NEXT_PUBLIC_UPSTASH_REDIS_REST_TOKEN: 'SECRET_EXPOSED_NEXT_PUBLIC_UPSTASH_REDIS_REST_TOKEN',
  NEXT_PUBLIC_TAVILY_SEARCH_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_TAVILY_SEARCH_API_KEY',
  NEXT_PUBLIC_OPENAI_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_OPENAI_API_KEY',
  NEXT_PUBLIC_ANTHROPIC_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_ANTHROPIC_API_KEY',
  NEXT_PUBLIC_GEMINI_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_GEMINI_API_KEY',
  NEXT_PUBLIC_GROQ_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_GROQ_API_KEY',
  NEXT_PUBLIC_OPENROUTER_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_OPENROUTER_API_KEY',
  NEXT_PUBLIC_NVIDIA_API_KEY: 'SECRET_EXPOSED_NEXT_PUBLIC_NVIDIA_API_KEY',
} as const;

export type ForbiddenPublicSecretEnvKey = keyof typeof FORBIDDEN_PUBLIC_SECRET_MAP;

export const FORBIDDEN_PUBLIC_SECRET_ENV_KEYS: readonly ForbiddenPublicSecretEnvKey[] = Object.keys(
  FORBIDDEN_PUBLIC_SECRET_MAP,
) as ForbiddenPublicSecretEnvKey[];

export type ProductionIssueCode =
  | (typeof FORBIDDEN_PUBLIC_SECRET_MAP)[ForbiddenPublicSecretEnvKey]
  | 'SECRET_VALUE_DUPLICATED_IN_NEXT_PUBLIC_ENV'
  | 'SECRET_NAME_EXPOSED_IN_NEXT_PUBLIC_ENV'
  | 'OWNER_SECRET_MISSING'
  | 'OWNER_SECRET_INSECURE_DEV_DEFAULT'
  | 'OWNER_SECRET_TOO_SHORT'
  | 'SUPABASE_URL_MISSING'
  | 'SUPABASE_URL_INVALID'
  | 'SUPABASE_URL_INSECURE_HTTP'
  | 'SUPABASE_SERVICE_ROLE_KEY_MISSING'
  | 'RAG_SERVER_SYNC_REQUIRES_SUPABASE'
  | 'RAG_SERVER_SYNC_INVALID_FLAG'
  | 'RATE_LIMIT_FAIL_CLOSED_WITHOUT_REDIS';

export type ProductionWarningCode =
  | 'OWNER_SECRET_MISSING_DEV_FALLBACK'
  | 'OWNER_SECRET_INSECURE_DEV_DEFAULT'
  | 'OWNER_SECRET_TOO_SHORT'
  | 'SUPABASE_PERSISTENCE_UNCONFIGURED'
  | 'SUPABASE_PARTIAL_CONFIGURATION'
  | 'SUPABASE_URL_INVALID'
  | 'SUPABASE_ANON_KEY_CANNOT_REPLACE_SERVICE_ROLE'
  | 'SUPABASE_AUTH_UNCONFIGURED'
  | 'SUPABASE_AUTH_ANON_KEY_MISSING'
  | 'SUPABASE_AUTH_URL_MISSING'
  | 'RATE_LIMIT_IN_MEMORY_FALLBACK'
  | 'RATE_LIMIT_FAIL_CLOSED_ACTIVE'
  | 'UPSTASH_PARTIAL_CONFIGURATION'
  | 'UPSTASH_URL_INVALID'
  | 'UPSTASH_URL_INSECURE_HTTP'
  | 'RAG_SERVER_SYNC_ENV_MISMATCH'
  | 'RAG_SERVER_SYNC_REQUIRES_SUPABASE'
  | 'RAG_SERVER_SYNC_INVALID_FLAG';

export interface ProductionReadinessSubsystems {
  ownerIdentity: boolean;
  persistence: boolean;
  /**
   * Verified-account (Supabase Auth) sign-in/sign-up in the browser. Needs the
   * public URL + publishable anon key; guest chat is unaffected when absent.
   */
  verifiedAccounts: boolean;
  distributedRateLimit: boolean;
  ragServerSync: boolean;
  secretHygiene: boolean;
}

export interface ProductionReadinessReport {
  ready: boolean;
  environment: string;
  subsystems: ProductionReadinessSubsystems;
  issues: ProductionIssueCode[];
  warnings: ProductionWarningCode[];
}

function trimEnv(value: string | undefined): string {
  return typeof value === 'string' ? value.trim() : '';
}

function resolveEnvironment(env: Record<string, string | undefined>): string {
  const raw = trimEnv(env.NODE_ENV).toLowerCase();
  if (!raw) return 'development';
  if (
    raw === 'production' ||
    raw === 'development' ||
    raw === 'test' ||
    raw === 'staging' ||
    raw === 'preview'
  ) {
    return raw;
  }
  return 'unknown';
}

function parseHttpProtocol(rawUrl: string): 'https:' | 'http:' | null {
  if (!rawUrl) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.protocol;
    }
    return null;
  } catch {
    return null;
  }
}

interface ParsedSyncToggle {
  state: 'unset' | 'enabled' | 'disabled' | 'invalid';
  enabled: boolean;
}

function parseSyncToggle(raw: string | undefined): ParsedSyncToggle {
  const normalized = trimEnv(raw).toLowerCase();
  if (!normalized) return { state: 'unset', enabled: false };
  if (normalized === '1' || normalized === 'true' || normalized === 'on' || normalized === 'yes') {
    return { state: 'enabled', enabled: true };
  }
  if (normalized === '0' || normalized === 'false' || normalized === 'off' || normalized === 'no') {
    return { state: 'disabled', enabled: false };
  }
  return { state: 'invalid', enabled: false };
}

/**
 * Evaluates production security and infrastructure readiness without logging or
 * returning any raw environment values, secrets, or internal URLs.
 */
export function evaluateProductionReadiness(
  env: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): ProductionReadinessReport {
  const safeEnv: Record<string, string | undefined> = env && typeof env === 'object' ? env : {};
  const environment = resolveEnvironment(safeEnv);
  const isProduction = environment === 'production';

  const issues: ProductionIssueCode[] = [];
  const warnings: ProductionWarningCode[] = [];

  // ---------------------------------------------------------------------------
  // 1. Secret Exposure Guard (critical across ALL environments)
  // ---------------------------------------------------------------------------
  let secretHygiene = true;

  for (const key of FORBIDDEN_PUBLIC_SECRET_ENV_KEYS) {
    if (trimEnv(safeEnv[key]).length > 0) {
      secretHygiene = false;
      issues.push(FORBIDDEN_PUBLIC_SECRET_MAP[key]);
    }
  }

  const ownerSecret = trimEnv(safeEnv.KAVORA_OWNER_SECRET);
  const serviceRoleKey = trimEnv(safeEnv.SUPABASE_SERVICE_ROLE_KEY);
  const upstashToken = trimEnv(safeEnv.UPSTASH_REDIS_REST_TOKEN);

  // Static issue codes only, even for unknown future provider names. Exclude
  // public values before collecting secrets so an anon key is not classified
  // as confidential. Include retained rotation keys as individual values too.
  const secretName =
    /(?:^|_)(?:SECRET|PASSWORD|TOKEN|API_KEY|ENCRYPTION_KEY|SERVICE_ROLE_KEY)(?:_|$)/i;
  const entries = Object.entries(safeEnv);
  if (
    entries.some(
      ([key, value]) =>
        key.startsWith('NEXT_PUBLIC_') &&
        !(key in FORBIDDEN_PUBLIC_SECRET_MAP) &&
        secretName.test(key) &&
        trimEnv(value),
    )
  ) {
    secretHygiene = false;
    issues.push('SECRET_NAME_EXPOSED_IN_NEXT_PUBLIC_ENV');
  }
  const serverSecrets = entries
    .filter(([key]) => !key.startsWith('NEXT_PUBLIC_') && secretName.test(key))
    .flatMap(([, value]) =>
      trimEnv(value)
        .split(',')
        .map((part) => part.trim()),
    )
    .filter(Boolean);

  if (serverSecrets.length > 0) {
    const serverSecretSet = new Set(serverSecrets);
    let duplicatedIntoPublic = false;
    for (const [envKey, rawVal] of Object.entries(safeEnv)) {
      if (!envKey.startsWith('NEXT_PUBLIC_')) continue;
      if (envKey in FORBIDDEN_PUBLIC_SECRET_MAP) continue;
      const trimmedVal = trimEnv(rawVal);
      if (trimmedVal.length > 0 && serverSecretSet.has(trimmedVal)) {
        duplicatedIntoPublic = true;
        break;
      }
    }
    if (duplicatedIntoPublic) {
      secretHygiene = false;
      issues.push('SECRET_VALUE_DUPLICATED_IN_NEXT_PUBLIC_ENV');
    }
  }

  // ---------------------------------------------------------------------------
  // 2. Owner Signing Readiness (KAVORA_OWNER_SECRET)
  // ---------------------------------------------------------------------------
  let ownerIdentity = false;
  if (!ownerSecret) {
    if (isProduction) {
      issues.push('OWNER_SECRET_MISSING');
    } else {
      warnings.push('OWNER_SECRET_MISSING_DEV_FALLBACK');
    }
  } else if (ownerSecret === KNOWN_INSECURE_DEV_OWNER_SECRET) {
    if (isProduction) {
      issues.push('OWNER_SECRET_INSECURE_DEV_DEFAULT');
    } else {
      warnings.push('OWNER_SECRET_INSECURE_DEV_DEFAULT');
    }
  } else if (ownerSecret.length < MIN_OWNER_SECRET_LENGTH) {
    if (isProduction) {
      issues.push('OWNER_SECRET_TOO_SHORT');
    } else {
      warnings.push('OWNER_SECRET_TOO_SHORT');
    }
  } else {
    ownerIdentity = true;
  }

  // ---------------------------------------------------------------------------
  // 3. Durable Persistence Readiness (Supabase URL + SUPABASE_SERVICE_ROLE_KEY)
  // ---------------------------------------------------------------------------
  const supabaseUrl = trimEnv(safeEnv.NEXT_PUBLIC_SUPABASE_URL) || trimEnv(safeEnv.SUPABASE_URL);
  const supabaseProtocol = parseHttpProtocol(supabaseUrl);
  const hasValidSupabaseUrl = isSecureSupabaseUrl(supabaseUrl, safeEnv);
  const hasServiceRoleKey = serviceRoleKey.length > 0;
  const hasAnonKeyOnly =
    !hasServiceRoleKey && trimEnv(safeEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY).length > 0;

  let persistence = false;
  if (hasValidSupabaseUrl && hasServiceRoleKey) {
    persistence = true;
  } else if (isProduction) {
    if (!supabaseUrl) {
      issues.push('SUPABASE_URL_MISSING');
    } else if (supabaseProtocol === 'http:') {
      issues.push('SUPABASE_URL_INSECURE_HTTP');
    } else if (!hasValidSupabaseUrl) {
      issues.push('SUPABASE_URL_INVALID');
    }
    if (!hasServiceRoleKey) {
      issues.push('SUPABASE_SERVICE_ROLE_KEY_MISSING');
      if (hasAnonKeyOnly) {
        warnings.push('SUPABASE_ANON_KEY_CANNOT_REPLACE_SERVICE_ROLE');
      }
    }
  } else {
    if (supabaseUrl && !hasValidSupabaseUrl) {
      warnings.push('SUPABASE_URL_INVALID');
    } else if (Boolean(supabaseUrl) !== hasServiceRoleKey) {
      warnings.push('SUPABASE_PARTIAL_CONFIGURATION');
    } else {
      warnings.push('SUPABASE_PERSISTENCE_UNCONFIGURED');
    }
    if (hasAnonKeyOnly) {
      warnings.push('SUPABASE_ANON_KEY_CANNOT_REPLACE_SERVICE_ROLE');
    }
  }

  // ---------------------------------------------------------------------------
  // 3b. Verified Accounts (Supabase Auth for the browser)
  //
  // Sign-in / sign-up / token refresh run in the browser with the public anon
  // key, and the server verifies issued JWTs with the service-role key. This is
  // an optional feature: guest chat keeps working without it, so a missing key
  // is a warning that names the failure mode instead of a readiness issue.
  // ---------------------------------------------------------------------------
  const anonKey = trimEnv(safeEnv.NEXT_PUBLIC_SUPABASE_ANON_KEY);
  const publicSupabaseUrl = trimEnv(safeEnv.NEXT_PUBLIC_SUPABASE_URL);
  const verifiedAccounts = isSecureSupabaseUrl(publicSupabaseUrl, safeEnv) && anonKey.length > 0;
  if (!verifiedAccounts) {
    warnings.push('SUPABASE_AUTH_UNCONFIGURED');
    if (!publicSupabaseUrl) {
      warnings.push('SUPABASE_AUTH_URL_MISSING');
    }
    if (!anonKey) {
      warnings.push('SUPABASE_AUTH_ANON_KEY_MISSING');
    }
  }

  // ---------------------------------------------------------------------------
  // 4. Distributed Rate Limiting Readiness (Upstash Redis REST)
  // ---------------------------------------------------------------------------
  const upstashUrl = trimEnv(safeEnv.UPSTASH_REDIS_REST_URL);
  const upstashProtocol = parseHttpProtocol(upstashUrl);
  const hasValidUpstashUrl = upstashProtocol !== null;
  const hasUpstashToken = upstashToken.length > 0;

  let distributedRateLimit = false;
  if (hasValidUpstashUrl && hasUpstashToken) {
    distributedRateLimit = true;
    if (isProduction && upstashProtocol === 'http:') {
      warnings.push('UPSTASH_URL_INSECURE_HTTP');
    }
  } else {
    if (upstashUrl && !hasValidUpstashUrl) {
      warnings.push('UPSTASH_URL_INVALID');
    } else if (Boolean(upstashUrl) !== hasUpstashToken) {
      warnings.push('UPSTASH_PARTIAL_CONFIGURATION');
    }
    if (isProduction) {
      if (trimEnv(safeEnv.KAVORA_RATE_LIMIT_FAIL_CLOSED).toLowerCase() === 'off') {
        warnings.push('RATE_LIMIT_IN_MEMORY_FALLBACK');
      } else {
        issues.push('RATE_LIMIT_FAIL_CLOSED_WITHOUT_REDIS');
      }
    }
  }

  // Production rate limiting is fail-closed by default. An explicit "off"
  // re-enables the documented per-process fallback during a deliberate
  // emergency, but is not a safe steady-state configuration.
  const failClosedRequested =
    trimEnv(safeEnv.KAVORA_RATE_LIMIT_FAIL_CLOSED).toLowerCase() !== 'off' && isProduction;
  if (failClosedRequested && distributedRateLimit) {
    warnings.push('RATE_LIMIT_FAIL_CLOSED_ACTIVE');
  }

  // ---------------------------------------------------------------------------
  // 5. RAG Server Sync Consistency
  // ---------------------------------------------------------------------------
  const serverRagSync = parseSyncToggle(safeEnv.KAVORA_MEMORY_SERVER_SYNC);
  const publicRagSync = parseSyncToggle(safeEnv.NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC);

  let ragServerSync = true;

  if (serverRagSync.state === 'invalid' || publicRagSync.state === 'invalid') {
    ragServerSync = false;
    if (isProduction) {
      issues.push('RAG_SERVER_SYNC_INVALID_FLAG');
    } else {
      warnings.push('RAG_SERVER_SYNC_INVALID_FLAG');
    }
  }

  if (serverRagSync.enabled !== publicRagSync.enabled) {
    ragServerSync = false;
    warnings.push('RAG_SERVER_SYNC_ENV_MISMATCH');
  }

  const isRagSyncEnabled = serverRagSync.enabled || publicRagSync.enabled;
  if (isRagSyncEnabled && !persistence) {
    ragServerSync = false;
    if (isProduction) {
      issues.push('RAG_SERVER_SYNC_REQUIRES_SUPABASE');
    } else {
      warnings.push('RAG_SERVER_SYNC_REQUIRES_SUPABASE');
    }
  }

  const ready =
    issues.length === 0 && secretHygiene && (!isProduction || (ownerIdentity && persistence));

  return {
    ready,
    environment,
    subsystems: {
      ownerIdentity,
      persistence,
      verifiedAccounts,
      distributedRateLimit,
      ragServerSync,
      secretHygiene,
    },
    issues,
    warnings,
  };
}
