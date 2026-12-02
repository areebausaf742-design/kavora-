// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isSupabaseConfigured,
} from '@/server/supabase/client';

const original = { ...process.env };
afterEach(() => { process.env = { ...original }; vi.unstubAllGlobals(); });

describe('security: no ANON key fallback in server-side supabaseConfig', () => {
  it('is NOT configured when only NEXT_PUBLIC_SUPABASE_ANON_KEY is present (service role missing)', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(isSupabaseConfigured()).toBe(false);
  });

  it('is NOT configured when SUPABASE_URL + anon key present but no service role key', () => {
    process.env.SUPABASE_URL = 'https://example.test/';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(isSupabaseConfigured()).toBe(false);
  });

  it('fails closed when only the anon key is present', async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(isSupabaseConfigured()).toBe(false);
    // supabaseSelect returns [] on failure (backward compat), supabaseSelectResult
    // returns { ok: false, error } to distinguish empty from unavailable.
  });

  it('is configured when SUPABASE_SERVICE_ROLE_KEY is present (even without anon key)', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(isSupabaseConfigured()).toBe(true);
  });

  it('is configured when both service role and anon key are present', () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.test/';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-key';
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'anon-key';
    expect(isSupabaseConfigured()).toBe(true);
  });

  it('is NOT configured when no keys are present at all', () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    expect(isSupabaseConfigured()).toBe(false);
  });
});
