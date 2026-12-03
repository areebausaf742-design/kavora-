// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchEntityVisuals, clearVisualCache } from '@/lib/visuals/entity-photo-fetcher';
import { getAuthedUser } from '@/server/supabase/user';
import { loadPostgrestRepositoryRecords } from '@/server/db/postgrest';

afterEach(() => {
  clearVisualCache();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function stalledUntilAbort(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    if (!signal) return;
    if (signal.aborted) { reject(signal.reason); return; }
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}

describe('upstream cancellation and deadlines', () => {
  it('aborts both Wikimedia requests when the visuals caller disconnects', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input, init) => {
      if (init?.signal) signals.push(init.signal);
      return stalledUntilAbort(init?.signal);
    }));
    const controller = new AbortController();
    const result = fetchEntityVisuals('Jupiter', { timeoutMs: 30_000, signal: controller.signal });
    await vi.waitFor(() => expect(signals).toHaveLength(2));
    controller.abort();
    await expect(result).resolves.toEqual([]);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it('composes Supabase Auth verification with request cancellation', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://upstream.test');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
    let upstreamSignal: AbortSignal | null | undefined;
    vi.stubGlobal('fetch', vi.fn(async (_input, init) => {
      upstreamSignal = init?.signal;
      return stalledUntilAbort(init?.signal);
    }));
    const controller = new AbortController();
    const request = new Request('https://app.test/api/settings', {
      headers: { authorization: 'Bearer user-token' }, signal: controller.signal,
    });
    const result = getAuthedUser(request);
    await vi.waitFor(() => expect(upstreamSignal).toBeTruthy());
    controller.abort();
    await expect(result).resolves.toBeNull();
    expect(upstreamSignal?.aborted).toBe(true);
  });

  it('gives every PostgREST snapshot call a bounded signal and honors caller cancellation', async () => {
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://upstream.test');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service-key');
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_input, init) => {
      if (init?.signal) signals.push(init.signal);
      return stalledUntilAbort(init?.signal);
    }));
    const controller = new AbortController();
    const result = loadPostgrestRepositoryRecords('owner', { signal: controller.signal });
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    controller.abort();
    await expect(result).rejects.toMatchObject({ kind: 'unavailable' });
    expect(signals[0]?.aborted).toBe(true);
  });
});
