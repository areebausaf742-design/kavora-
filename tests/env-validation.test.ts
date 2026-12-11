// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { evaluateProductionReadiness } from '@/server/config/prod-env-check';

const production = {
  NODE_ENV: 'production',
  KAVORA_OWNER_SECRET: 'fixture-owner-signing-value-long-enough-for-test',
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'fixture-private-service-value',
  NEXT_PUBLIC_SUPABASE_URL: 'https://fixture.supabase.co',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-public-anon',
  UPSTASH_REDIS_REST_URL: 'https://fixture.upstash.io',
  UPSTASH_REDIS_REST_TOKEN: 'fixture-private-redis-value',
};

function cli(env: Record<string, string> = {}, ...args: string[]) {
  return spawnSync(process.execPath, ['scripts/validate-env.mts', ...args], {
    cwd: process.cwd(),
    env: { PATH: process.env.PATH, NODE_ENV: 'test', ...env },
    encoding: 'utf8',
    timeout: 10_000,
  });
}

describe('offline environment validation command and shared health policy', () => {
  it.each([
    'NEXT_PUBLIC_KAVORA_PLUGIN_ENCRYPTION_KEY',
    'NEXT_PUBLIC_KAVORA_PLUGIN_GITHUB_CLIENT_SECRET',
    'NEXT_PUBLIC_FUTURE_PROVIDER_API_KEY',
    'NEXT_PUBLIC_KAVORA_OWNER_SECRET_PREVIOUS',
  ])('fails closed for additional public secret names (%s)', (key) => {
    const report = evaluateProductionReadiness({
      ...production,
      [key]: 'fixture-private-unexpected',
    });
    expect(report.ready).toBe(false);
    expect(report.subsystems.secretHygiene).toBe(false);
    expect(report.issues).toContain('SECRET_NAME_EXPOSED_IN_NEXT_PUBLIC_ENV');
    expect(JSON.stringify(report)).not.toContain('fixture-private-unexpected');
  });

  it.each([
    'GEMINI_API_KEY',
    'KAVORA_PLUGIN_ENCRYPTION_KEY',
    'KAVORA_PLUGIN_LINEAR_CLIENT_SECRET',
    'KAVORA_OWNER_SECRET_PREVIOUS',
  ])('catches a server secret copied into an innocently named public variable (%s)', (key) => {
    const report = evaluateProductionReadiness({
      ...production,
      [key]: 'opaque-server-only-fixture',
      NEXT_PUBLIC_LABEL: 'opaque-server-only-fixture',
    });
    expect(report.ready).toBe(false);
    expect(report.issues).toContain('SECRET_VALUE_DUPLICATED_IN_NEXT_PUBLIC_ENV');
  });

  it('does not report browser sign-in ready when only the server Supabase URL exists', () => {
    const report = evaluateProductionReadiness({ ...production, NEXT_PUBLIC_SUPABASE_URL: '' });
    expect(report.subsystems.persistence).toBe(true);
    expect(report.subsystems.verifiedAccounts).toBe(false);
    expect(report.warnings).toContain('SUPABASE_AUTH_URL_MISSING');
  });

  it('exits successfully for valid production configuration without contacting services', () => {
    const result = cli(production);
    expect(result.status, result.stderr).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report.ready).toBe(true);
    expect(report.environment).toBe('production');
    expect(result.stdout).not.toContain(production.SUPABASE_SERVICE_ROLE_KEY);
    expect(result.stdout).not.toContain(production.SUPABASE_URL);
  });

  it('defaults to production validation and returns only safe diagnostics on failure', () => {
    const result = cli({
      SUPABASE_URL: 'http://fixture.invalid',
      SUPABASE_SERVICE_ROLE_KEY: 'private-test-value',
    });
    expect(result.status).toBe(1);
    const report = JSON.parse(result.stdout);
    expect(report.ready).toBe(false);
    expect(report.issues).toContain('SUPABASE_URL_INSECURE_HTTP');
    expect(result.stdout + result.stderr).not.toContain('private-test-value');
    expect(result.stdout + result.stderr).not.toContain('http://fixture.invalid');
  });

  it('provides help without requiring secrets', () => {
    const result = cli({}, '--help');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('offline');
    expect(result.stdout).toContain('validate:env');
  });
});

describe('optional live security probe safety', () => {
  function probe(...args: string[]) {
    return spawnSync(process.execPath, ['scripts/verify-production-security.mjs', ...args], {
      cwd: process.cwd(),
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'production',
        SUPABASE_URL: 'http://127.0.0.1:1',
        SUPABASE_SERVICE_ROLE_KEY: 'private-test-probe-key',
      },
      encoding: 'utf8',
      timeout: 5_000,
    });
  }
  it('does not contact Supabase merely because credentials are present', () => {
    const result = probe();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain('--live');
    expect(result.stdout + result.stderr).not.toContain('127.0.0.1');
  });
  it('requires secure transport before any explicitly requested live probe', () => {
    const result = probe('--live');
    expect(result.status).toBe(1);
    expect(result.stdout + result.stderr).toContain('Live probe requires a secure Supabase URL');
    expect(result.stdout + result.stderr).not.toContain('private-test-probe-key');
    expect(result.stdout + result.stderr).not.toContain('127.0.0.1');
  });
});
