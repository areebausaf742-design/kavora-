// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createToolExecutionAuditor,
  type ToolExecutionAuditEvent,
} from '@/server/plugins/runtime/audit';
import {
  REDACTED,
  scrubLogFields,
  scrubSecrets,
  scrubStructuredError,
  safeErrorDescription,
} from '@/server/plugins/runtime/redact';
import type { StructuredPluginError } from '@/server/plugins/contracts';
import { encryptSecret } from '@/server/plugins/connections/crypto';

const env = {
  NODE_ENV: 'production',
  SUPABASE_URL: 'https://fixture.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'test-only-private-service-key',
};
const event: ToolExecutionAuditEvent = {
  ownerId: '11111111-1111-4111-8111-111111111111',
  providerId: 'github',
  stepId: 's',
  toolName: 'repo.read',
  traceId: 'trace',
  ok: true,
  durationMs: 1,
  attempts: 1,
};
afterEach(() => vi.restoreAllMocks());

describe('audit outage admission and deadlines', () => {
  it('bounds saturation without an unbounded queue and recovers capacity when requests settle', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const pending: ((value: Response) => void)[] = [];
    let active = 0;
    let peak = 0;
    const sink = createToolExecutionAuditor({
      env,
      maxConcurrent: 2,
      timeoutMs: 25,
      fetchImpl: async () => {
        active++;
        peak = Math.max(peak, active);
        const response = await new Promise<Response>((resolve) => pending.push(resolve));
        active--;
        return response;
      },
    });
    // This deliberately non-cooperative fetch ignores abort. Producers must
    // still settle, and abandoned network work must continue occupying its cap.
    await Promise.all(Array.from({ length: 100 }, () => sink(event)));
    expect(peak).toBe(2);
    expect(pending).toHaveLength(2);
    await sink(event);
    expect(pending).toHaveLength(2);
    for (const resolve of pending.splice(0)) resolve(new Response(null, { status: 204 }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const recovered = sink(event);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(pending).toHaveLength(1);
    pending[0](new Response(null, { status: 204 }));
    await recovered;
    expect(peak).toBe(2);
  });

  it('isolates repeated 503/outage failures and never logs database bodies, credentials or raw error messages', async () => {
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    const sink = createToolExecutionAuditor({
      env,
      fetchImpl: async () => {
        if (++calls % 2) {
          const error = new Error(`database unavailable: ${env.SUPABASE_SERVICE_ROLE_KEY}`);
          error.name = env.SUPABASE_SERVICE_ROLE_KEY;
          throw error;
        }
        return new Response(`raw upstream secret ${env.SUPABASE_SERVICE_ROLE_KEY}`, {
          status: 503,
        });
      },
    });
    for (let index = 0; index < 20; index++)
      await expect(Promise.resolve(sink(event))).resolves.toBeUndefined();
    expect(calls).toBe(20);
    expect(JSON.stringify(logs.mock.calls)).not.toContain(env.SUPABASE_SERVICE_ROLE_KEY);
    expect(JSON.stringify(logs.mock.calls)).not.toContain('raw upstream secret');
  });
});

describe('unexpected provider error structures', () => {
  it('redacts actual colon-delimited AES-GCM envelopes, not just placeholder tokens', () => {
    const envelope = encryptSecret('test-only-plaintext', 'test-aad', {
      KAVORA_PLUGIN_ENCRYPTION_KEY: 'ab'.repeat(32),
    }).envelope;
    expect(scrubSecrets(`upstream echoed ${envelope}`)).toBe(`upstream echoed ${REDACTED}`);
  });

  it('drops nested/cyclic details and unrecognized error properties before serialization', () => {
    const nested: Record<string, unknown> = { password: 'opaque-test-password' };
    nested.self = nested;
    const error = {
      code: 'PROVIDER_UNAVAILABLE',
      message: 'upstream failed',
      retryable: true,
      headers: { authorization: 'opaque-test-authorization' },
      details: {
        nested,
        clientSecret: 'opaque-test-client-secret',
        accessToken: 'opaque-test-access-token',
        status: 503,
      },
    } as unknown as StructuredPluginError;
    const safe = scrubStructuredError(error);
    expect(safe.details).toEqual({
      nested: '[OBJECT]',
      clientSecret: REDACTED,
      accessToken: REDACTED,
      status: 503,
    });
    expect(safe).not.toHaveProperty('headers');
    expect(() => JSON.stringify(safe)).not.toThrow();
    expect(JSON.stringify(safe)).not.toContain('opaque-test-');
  });

  it('does not execute hostile accessors or inherited toJSON methods while scrubbing log details', () => {
    const hostile = Object.create({
      toJSON() {
        throw new Error('must not execute');
      },
    });
    Object.defineProperty(hostile, 'status', {
      enumerable: true,
      get() {
        throw new Error('must not execute');
      },
    });
    hostile.nested = { api_key: 'opaque-test-secret' };
    expect(scrubLogFields(hostile)).toEqual({ status: '[OBJECT]', nested: '[OBJECT]' });
  });

  it('scrubs an unexpected Error.name as well as its message', () => {
    const error = new Error('safe failure');
    error.name = `Bearer ${'a'.repeat(24)}`;
    expect(safeErrorDescription(error)).toEqual({
      name: `Bearer ${REDACTED}`,
      message: 'safe failure',
    });
  });
});
