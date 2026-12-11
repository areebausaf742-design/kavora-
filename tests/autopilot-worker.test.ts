import { describe, expect, it, vi } from 'vitest';
import {
  createJobHandler,
  createRpcClient,
  parseClaimResponse,
  readWorkerConfig,
  runWorker,
} from '../scripts/autopilot-worker.mjs';

const enabledEnv = {
  AUTOPILOT_WORKER_ENABLED: 'on',
  SUPABASE_URL: 'https://project.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
};

describe('autopilot worker configuration', () => {
  it('fails closed unless explicitly enabled', () => {
    expect(() => readWorkerConfig({ ...enabledEnv, AUTOPILOT_WORKER_ENABLED: 'off' })).toThrow(
      'autopilot_worker_disabled',
    );
  });

  it('requires server-only Supabase credentials and HTTPS', () => {
    expect(() => readWorkerConfig({ ...enabledEnv, SUPABASE_SERVICE_ROLE_KEY: '' })).toThrow(
      'missing_worker_database_configuration',
    );
    expect(() =>
      readWorkerConfig({ ...enabledEnv, SUPABASE_URL: 'http://db.example.com' }),
    ).toThrow('supabase_url_must_use_https');
    expect(() =>
      readWorkerConfig({ ...enabledEnv, SUPABASE_URL: 'https://user:pass@db.example.com' }),
    ).toThrow('invalid_supabase_url');
  });

  it('rejects invalid polling and lease values', () => {
    expect(() => readWorkerConfig({ ...enabledEnv, AUTOPILOT_POLL_INTERVAL_MS: '0' })).toThrow(
      'invalid_autopilot_poll_interval_ms',
    );
    expect(() => readWorkerConfig({ ...enabledEnv, AUTOPILOT_LEASE_SECONDS: '10' })).toThrow(
      'invalid_autopilot_lease_seconds',
    );
  });

  it('uses bounded defaults and accepts a local development URL', () => {
    expect(
      readWorkerConfig({
        ...enabledEnv,
        SUPABASE_URL: 'http://127.0.0.1:54321',
        NODE_ENV: 'development',
        AUTOPILOT_WORKER_ID: 'test-worker',
      }),
    ).toMatchObject({
      supabaseUrl: 'http://127.0.0.1:54321',
      workerId: expect.stringMatching(/^test-worker-/),
      pollIntervalMs: 5000,
      leaseSeconds: 300,
    });
  });
});

describe('autopilot worker RPC client', () => {
  it('uses the service role only in server-side request headers', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify([{ job_id: 'job-1' }]), { status: 200 }));
    const callRpc = createRpcClient({
      supabaseUrl: 'https://project.supabase.co',
      serviceRoleKey: 'server-only-key',
      fetchImpl,
    });

    await expect(
      callRpc('kavora_autopilot_claim_job', { p_worker_id: 'worker-1' }),
    ).resolves.toEqual([{ job_id: 'job-1' }]);

    const [url, options] = fetchImpl.mock.calls[0];
    expect(String(url)).toBe('https://project.supabase.co/rest/v1/rpc/kavora_autopilot_claim_job');
    expect(options.headers.apikey).toBe('server-only-key');
    expect(options.headers.authorization).toBe('Bearer server-only-key');
    expect(options.body).toBe(JSON.stringify({ p_worker_id: 'worker-1' }));
  });

  it('does not expose response bodies in database errors', async () => {
    const callRpc = createRpcClient({
      supabaseUrl: 'https://project.supabase.co',
      serviceRoleKey: 'server-only-key',
      fetchImpl: vi.fn().mockResolvedValue(new Response('private response body', { status: 500 })),
    });

    await expect(callRpc('kavora_autopilot_claim_job', {})).rejects.toThrow(
      'supabase_rpc_failed_500',
    );
  });

  it('only calls known worker RPC functions', async () => {
    const fetchImpl = vi.fn();
    const callRpc = createRpcClient({
      supabaseUrl: 'https://project.supabase.co',
      serviceRoleKey: 'server-only-key',
      fetchImpl,
    });

    await expect(callRpc('arbitrary_function', {})).rejects.toThrow('unsupported_autopilot_rpc');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('autopilot job handlers', () => {
  it('records heartbeat jobs and rejects unknown job types', async () => {
    const handler = createJobHandler();
    await expect(
      handler({
        job_id: 'heartbeat-1',
        job_type: 'worker_heartbeat',
        payload: {},
      }),
    ).resolves.toMatchObject({ status: 'ok' });
    await expect(
      handler({
        job_id: 'unknown-1',
        job_type: 'arbitrary_code',
        payload: {},
      }),
    ).rejects.toThrow('unsupported_job_type');
  });

  it('validates claim responses rather than treating malformed data as an empty queue', () => {
    expect(parseClaimResponse([])).toBeNull();
    expect(
      parseClaimResponse([
        {
          job_id: 'heartbeat-1',
          job_type: 'worker_heartbeat',
          payload: {},
        },
      ]),
    ).toMatchObject({ job_id: 'heartbeat-1' });
    expect(() => parseClaimResponse({ job_id: 'heartbeat-1' })).toThrow('invalid_claim_response');
    expect(() => parseClaimResponse([null])).toThrow('invalid_claim_response');
  });
});

describe('autopilot worker lifecycle', () => {
  it('claims and completes a job before releasing during shutdown', async () => {
    const controller = new AbortController();
    let claimCount = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const functionName = new URL(String(input)).pathname.split('/').at(-1);
      if (functionName === 'kavora_autopilot_claim_job') {
        claimCount += 1;
        if (claimCount === 1) {
          return new Response(
            JSON.stringify([
              {
                job_id: 'heartbeat-1',
                job_type: 'worker_heartbeat',
                payload: {},
              },
            ]),
            { status: 200 },
          );
        }
        controller.abort();
        return new Response('[]', { status: 200 });
      }

      return new Response('true', { status: 200 });
    });

    await runWorker(
      {
        supabaseUrl: 'https://project.supabase.co',
        serviceRoleKey: 'server-only-key',
        workerId: 'test-worker-id',
        pollIntervalMs: 1000,
        leaseSeconds: 30,
      },
      { fetchImpl, signal: controller.signal },
    );

    const calledFunctions = fetchImpl.mock.calls.map(([input]) =>
      new URL(String(input)).pathname.split('/').at(-1),
    );
    expect(calledFunctions).toContain('kavora_autopilot_complete_job');
    expect(calledFunctions.at(-1)).toBe('kavora_autopilot_release_worker');
  });
});

describe('worker credential transport policy', () => {
  it.each([
    { NODE_ENV: 'production' },
    { NODE_ENV: undefined },
    { NODE_ENV: 'test', VERCEL_ENV: 'preview' },
  ])('denies loopback HTTP outside explicit local development/test (%j)', (env) => {
    expect(() =>
      readWorkerConfig({ ...enabledEnv, ...env, SUPABASE_URL: 'http://127.0.0.1:54321' }),
    ).toThrow('supabase_url_must_use_https');
  });

  it('rechecks raw RPC client configuration instead of trusting its caller', () => {
    expect(() =>
      createRpcClient({
        supabaseUrl: 'http://project.supabase.co',
        serviceRoleKey: 'synthetic-private-service-key',
      }),
    ).toThrow('invalid_worker_database_configuration');
  });

  it('disables HTTP redirects and cache for credentialed RPCs', async () => {
    const network = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe('error');
      expect(init?.cache).toBe('no-store');
      return Response.json(true);
    });
    const rpc = createRpcClient({
      supabaseUrl: 'https://project.supabase.co',
      serviceRoleKey: 'synthetic-private-service-key',
      fetchImpl: network,
    });
    await expect(rpc('kavora_autopilot_claim_job', {})).resolves.toBe(true);
  });
});
