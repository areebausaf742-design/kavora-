// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSecureSupabaseUrl, resolveSecureSupabaseUrl } from '@/server/supabase/url-policy';
import { isPluginPersistenceConfigured } from '@/server/plugins/connections/store';
import { isVerifiedAuthConfigured } from '@/server/plugins/connections/auth';

import { isPostgrestConfigured } from '@/server/db/postgrest';
import {
  isSupabaseConfigured,
  supabaseSelectResult,
  supabaseRpc,
  supabaseUpsert,
} from '@/server/supabase/client';
import { getAuthedUser } from '@/server/supabase/user';
import { evaluateProductionReadiness } from '@/server/config/prod-env-check';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const PROD = { NODE_ENV: 'production' };
const DEV = { NODE_ENV: 'development' };
const TEST = { NODE_ENV: 'test' };

describe('Supabase HTTPS enforcement', () => {
  it.each([undefined, '', 'staging', 'preview', 'unknown'])(
    'denies loopback HTTP unless development/test is explicit (%s)',
    (nodeEnv) => {
      expect(isSecureSupabaseUrl('http://localhost:54321', { NODE_ENV: nodeEnv })).toBe(false);
    },
  );

  it.each([
    'https://user:password@proj.supabase.co',
    'https://proj.supabase.co?token=secret',
    'https://proj.supabase.co#secret',
  ])('rejects credentials/query/fragment in the base URL (%s)', (url) => {
    expect(isSecureSupabaseUrl(url, PROD)).toBe(false);
  });

  it('denies loopback HTTP in deployed preview even if NODE_ENV is development', () => {
    expect(
      isSecureSupabaseUrl('http://localhost:54321', {
        NODE_ENV: 'development',
        VERCEL_ENV: 'preview',
      }),
    ).toBe(false);
  });

  it('all credentialed server adapters refuse production HTTP without making a request', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'http://localhost:54321');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'synthetic-service-key');
    const network = vi.fn(() => {
      throw new Error('credentials must never leave this process');
    });
    vi.stubGlobal('fetch', network);
    expect(isPostgrestConfigured()).toBe(false);
    expect(isSupabaseConfigured()).toBe(false);
    expect(await supabaseUpsert('user_settings', [{ id: 'test' }])).toBe(false);
    expect(
      await getAuthedUser(
        new Request('https://app.example.com', {
          headers: { authorization: 'Bearer synthetic-user-token' },
        }),
      ),
    ).toBeNull();
    expect(network).not.toHaveBeenCalled();
    const report = evaluateProductionReadiness({
      NODE_ENV: 'production',
      SUPABASE_URL: 'http://localhost:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
    });
    expect(report.subsystems.persistence).toBe(false);
    expect(report.issues).toContain('SUPABASE_URL_INSECURE_HTTP');
  });

  it.each([
    ['https://user:password@proj.supabase.co', 'production'],
    ['https://proj.supabase.co?token=secret', 'production'],
    ['https://proj.supabase.co#secret', 'production'],
    ['http://public.example.com', 'development'],
    ['http://localhost:54321', 'preview'],
  ])('readiness agrees with the credentialed URL policy (%s, %s)', (url, nodeEnv) => {
    const report = evaluateProductionReadiness({
      NODE_ENV: nodeEnv,
      NEXT_PUBLIC_SUPABASE_URL: url,
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'public-anon',
    });
    expect(report.subsystems.persistence).toBe(false);
    expect(report.subsystems.verifiedAccounts).toBe(false);
  });

  it('readiness denies development loopback HTTP when running in a deployed preview', () => {
    const report = evaluateProductionReadiness({
      NODE_ENV: 'development',
      VERCEL_ENV: 'preview',
      SUPABASE_URL: 'http://localhost:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'synthetic-service-key',
    });
    expect(report.subsystems.persistence).toBe(false);
  });

  it('accepts https in every environment', () => {
    for (const env of [PROD, DEV, TEST, {}]) {
      expect(isSecureSupabaseUrl('https://proj.supabase.co', env)).toBe(true);
      expect(isSecureSupabaseUrl('https://proj.supabase.co/', env)).toBe(true);
    }
  });

  it('rejects http to a public host in production', () => {
    expect(isSecureSupabaseUrl('http://proj.supabase.co', PROD)).toBe(false);
    expect(isSecureSupabaseUrl('http://evil.example.com', PROD)).toBe(false);
  });

  it('rejects http to a public host outside production', () => {
    expect(isSecureSupabaseUrl('http://proj.supabase.co', DEV)).toBe(false);
    expect(isSecureSupabaseUrl('http://proj.supabase.co', TEST)).toBe(false);
    expect(isSecureSupabaseUrl('http://proj.supabase.co', {})).toBe(false);
  });

  it('allows http only for loopback hosts outside production', () => {
    for (const host of ['http://localhost:54321', 'http://127.0.0.1:54321', 'http://[::1]:54321']) {
      expect(isSecureSupabaseUrl(host, DEV), host).toBe(true);
      expect(isSecureSupabaseUrl(host, TEST), host).toBe(true);
      expect(isSecureSupabaseUrl(host, PROD), host).toBe(false);
    }
  });

  it('rejects non-HTTP schemes and unparseable URLs', () => {
    expect(isSecureSupabaseUrl('ftp://proj.supabase.co', DEV)).toBe(false);
    expect(isSecureSupabaseUrl('not-a-url', DEV)).toBe(false);
    expect(isSecureSupabaseUrl('', DEV)).toBe(false);
  });

  it('treats staging/preview as production-like (https required)', () => {
    expect(isSecureSupabaseUrl('http://localhost:54321', { NODE_ENV: 'staging' })).toBe(false);
    expect(isSecureSupabaseUrl('http://localhost:54321', { NODE_ENV: 'preview' })).toBe(false);
  });

  it('resolveSecureSupabaseUrl prefers NEXT_PUBLIC_ and strips trailing slashes', () => {
    expect(
      resolveSecureSupabaseUrl({
        NEXT_PUBLIC_SUPABASE_URL: 'https://a.supabase.co/',
        SUPABASE_URL: 'https://b.supabase.co',
        NODE_ENV: 'production',
      }),
    ).toBe('https://a.supabase.co');
    expect(
      resolveSecureSupabaseUrl({
        SUPABASE_URL: 'https://b.supabase.co',
        NODE_ENV: 'production',
      }),
    ).toBe('https://b.supabase.co');
  });

  it('resolveSecureSupabaseUrl returns null for insecure production URLs', () => {
    expect(
      resolveSecureSupabaseUrl({
        NEXT_PUBLIC_SUPABASE_URL: 'http://proj.supabase.co',
        NODE_ENV: 'production',
      }),
    ).toBeNull();
  });

  it('plugin persistence fails closed on insecure URLs', () => {
    const key = 'synthetic-service-role-key';
    expect(
      isPluginPersistenceConfigured({
        NEXT_PUBLIC_SUPABASE_URL: 'http://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: key,
        NODE_ENV: 'production',
      }),
    ).toBe(false);
    expect(
      isPluginPersistenceConfigured({
        NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: key,
        NODE_ENV: 'production',
      }),
    ).toBe(true);
    expect(
      isPluginPersistenceConfigured({
        NEXT_PUBLIC_SUPABASE_URL: 'http://localhost:54321',
        SUPABASE_SERVICE_ROLE_KEY: key,
        NODE_ENV: 'development',
      }),
    ).toBe(true);
  });

  it('verified auth fails closed on insecure URLs', () => {
    const key = 'synthetic-service-role-key';
    expect(
      isVerifiedAuthConfigured({
        NEXT_PUBLIC_SUPABASE_URL: 'http://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: key,
        NODE_ENV: 'production',
      }),
    ).toBe(false);
    expect(
      isVerifiedAuthConfigured({
        NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: key,
        NODE_ENV: 'production',
      }),
    ).toBe(true);
  });
});

describe('Supabase transport failure sanitization', () => {
  it.each(['read', 'rpc'] as const)(
    'returns fixed %s errors instead of an upstream exception',
    async (operation) => {
      const secret = 'synthetic-private-network-exception';
      vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://project.supabase.co');
      vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', secret);
      const error = new Error(secret);
      error.name = secret;
      vi.stubGlobal('fetch', async () => {
        throw error;
      });
      const result =
        operation === 'read'
          ? await supabaseSelectResult('kavora_rag_documents')
          : await supabaseRpc('kavora_delete_rag_documents', {});
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.name).toBe('Error');
        expect(result.error.message).toBe(
          operation === 'read' ? 'Supabase read failed.' : 'Supabase RPC failed.',
        );
        expect(result.error).not.toHaveProperty('cause');
      }
    },
  );
});
