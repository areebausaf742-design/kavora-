/**
 * Resilience, audit and secret-scrubbing for the plugin runtime.
 *
 * Simulates the GitHub adapter hanging (never settling, ignoring abort) or
 * failing with a 500-style error that embeds live credentials, and asserts:
 *  - the DAG executor times the step out and the run returns promptly —
 *    the chat turn never hangs and the server never crashes,
 *  - every executed step (success and failure) queues an audit event for
 *    `public.kavora_plugin_connection_events`,
 *  - the default auditor posts a credential-free row, swallows insert
 *    failures, and bounds a hanging insert,
 *  - the LLM receives a safe delimited fallback instead of raw provider text,
 *  - access tokens, refresh tokens and the encryption key never reach a log,
 *    a trace, or the prompt block.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { executePlan } from '@/server/plugins/runtime/executor';
import { createPluginRuntime, DEFAULT_EXECUTION_LIMITS } from '@/server/plugins/runtime';
import {
  buildToolExecutionAuditRow,
  createToolExecutionAuditor,
  type ToolExecutionAuditEvent,
} from '@/server/plugins/runtime/audit';
import { scrubSecrets, scrubStructuredError } from '@/server/plugins/runtime/redact';
import { ConcurrencyGate } from '@/server/plugins/runtime/limiter';
import { ExecutionTracer } from '@/server/plugins/runtime/tracing';
import type { ExecutionPlan, ExecutionPlanStep } from '@/server/plugins/contracts';
import { FakeAdapter, OWNER_A, connection, githubTools } from './fixtures';

const VALID_OWNER = '11111111-2222-4333-8444-555555555555';
const VALID_CONNECTION = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const SERVICE_KEY = 'ci-dummy-service-role-key-never-log-me';
const GITHUB_PAT = `ghp_${'A'.repeat(36)}`;
const ENCRYPTION_KEY = 'd'.repeat(64);
const INSPECT_MESSAGE = 'Inspect acme/api and identify all important problems in the code';

afterEach(() => {
  vi.restoreAllMocks();
});

function collectSink(into: ToolExecutionAuditEvent[]) {
  return (event: ToolExecutionAuditEvent) => {
    into.push(event);
  };
}

function runtimeWithAudit(
  adapter: FakeAdapter,
  audit: (event: ToolExecutionAuditEvent) => void,
  limits: Partial<typeof DEFAULT_EXECUTION_LIMITS> = {},
) {
  return createPluginRuntime({
    adapters: [adapter],
    listConnections: async () => [connection({ connectionId: 'c1' })],
    auditSink: audit,
    limits: { runTimeoutMs: 4_000, stepTimeoutMs: 500, maxRetries: 0, ...limits },
  });
}

describe('DAG executor resilience', () => {
  it('times out a hanging GitHub adapter, audits the failure, and returns a safe fallback', async () => {
    const auditEvents: ToolExecutionAuditEvent[] = [];
    // Never settles and ignores abort — the exact "GitHub API hangs" scenario.
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: () => new Promise(() => {}),
    });
    const runtime = runtimeWithAudit(adapter, collectSink(auditEvents), {
      stepTimeoutMs: 60,
      runTimeoutMs: 2_000,
    });

    const started = Date.now();
    const { result, events } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'resilience-hang' },
      userMessage: INSPECT_MESSAGE,
    });
    const elapsed = Date.now() - started;

    // The whole turn is bounded: step timeout + flush ceiling, far below chat budgets.
    expect(elapsed).toBeLessThan(2_000);
    expect(result.state).toBe('failed');
    expect(result.errors.some((error) => error.code === 'TIMEOUT')).toBe(true);

    // Safe fallback for the LLM: a delimited block that reports the failure
    // instead of letting the model invent provider results.
    expect(result.promptBlock).toBeDefined();
    expect(result.promptBlock).toContain('<plugin_results>');
    expect(result.promptBlock).toContain('could not complete');
    expect(result.promptBlock).toContain('TIMEOUT');
    expect(result.promptBlock).toContain('</plugin_results>');

    // Every executed step produced a tool_failed audit event.
    expect(auditEvents.length).toBeGreaterThanOrEqual(1);
    expect(auditEvents.every((event) => event.ok === false)).toBe(true);
    expect(auditEvents[0]).toMatchObject({
      providerId: 'github',
      connectionId: 'c1',
      ok: false,
      errorCode: 'TIMEOUT',
      toolName: expect.any(String),
      stepId: expect.any(String),
      traceId: expect.stringContaining('plg_'),
    });

    // Nothing secret-shaped escapes into the result or the trace.
    expect(JSON.stringify({ result, events })).not.toMatch(
      /ghp_[A-Za-z0-9]|refresh_token|access_token|Bearer\s+[A-Za-z0-9]/,
    );
  });

  it('scrubs secrets from a provider 500 error, audits it, and keeps the server up', async () => {
    const consoleCalls: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...args) => {
      consoleCalls.push(args);
    });
    vi.spyOn(console, 'warn').mockImplementation((...args) => {
      consoleCalls.push(args);
    });
    const auditEvents: ToolExecutionAuditEvent[] = [];
    const upstreamMessage = `HTTP 500 from api.github.com; Authorization: Bearer ${GITHUB_PAT}; refresh_token=v1:${'B'.repeat(40)}`;
    const adapter = new FakeAdapter({
      tools: githubTools(),
      onInvoke: async () => ({
        ok: false as const,
        error: {
          code: 'PROVIDER_UNAVAILABLE' as const,
          message: upstreamMessage,
          retryable: false,
        },
      }),
    });
    const runtime = runtimeWithAudit(adapter, collectSink(auditEvents));

    const { result, events } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'resilience-500' },
      userMessage: INSPECT_MESSAGE,
    });

    expect(result.state).toBe('failed');
    expect(result.errors.some((error) => error.code === 'PROVIDER_UNAVAILABLE')).toBe(true);

    // The upstream body (token + refresh-token envelope) is scrubbed everywhere.
    const serialized = JSON.stringify({ result, events });
    expect(serialized).not.toContain(GITHUB_PAT);
    expect(serialized).not.toContain(`v1:${'B'.repeat(40)}`);
    expect(serialized).not.toMatch(/ghp_[A-Za-z0-9]/);
    expect(result.promptBlock).toBeDefined();
    expect(result.promptBlock).toContain('[REDACTED]');

    // Failure audited with its structured code (no upstream text in the row).
    expect(auditEvents.length).toBeGreaterThanOrEqual(1);
    expect(auditEvents.every((event) => event.ok === false)).toBe(true);
    expect(auditEvents.map((event) => event.errorCode)).toContain('PROVIDER_UNAVAILABLE');

    // No runtime console output may carry the credentials either.
    expect(JSON.stringify(consoleCalls)).not.toContain(GITHUB_PAT);
    expect(JSON.stringify(consoleCalls)).not.toContain(SERVICE_KEY);
  });

  it('writes audit entries for 401 (PROVIDER_AUTH) and 403 (INSUFFICIENT_SCOPE) failures', async () => {
    const auditEvents: ToolExecutionAuditEvent[] = [];
    const scenarios = [
      { code: 'PROVIDER_AUTH' as const, http: '401' },
      { code: 'INSUFFICIENT_SCOPE' as const, http: '403' },
    ];
    for (const scenario of scenarios) {
      const adapter = new FakeAdapter({
        tools: githubTools(),
        onInvoke: async () => ({
          ok: false as const,
          error: {
            code: scenario.code,
            message: `The provider rejected the request (${scenario.http}).`,
            retryable: false,
          },
        }),
      });
      const runtime = runtimeWithAudit(adapter, collectSink(auditEvents));
      const { result } = await runtime.orchestrate({
        owner: { ownerId: OWNER_A, requestId: `resilience-${scenario.http}` },
        userMessage: INSPECT_MESSAGE,
      });
      expect(result.state).toBe('failed');
    }
    const failureCodes = auditEvents.filter((event) => !event.ok).map((event) => event.errorCode);
    expect(failureCodes).toContain('PROVIDER_AUTH');
    expect(failureCodes).toContain('INSUFFICIENT_SCOPE');
  });

  it('writes an audit entry for every successful tool execution', async () => {
    const auditEvents: ToolExecutionAuditEvent[] = [];
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = runtimeWithAudit(adapter, collectSink(auditEvents));

    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'resilience-ok' },
      userMessage: INSPECT_MESSAGE,
    });

    expect(result.state).toBe('completed');
    expect(auditEvents.length).toBeGreaterThanOrEqual(1);
    expect(auditEvents.every((event) => event.ok)).toBe(true);
    expect(auditEvents.every((event) => event.errorCode === undefined)).toBe(true);
    expect(auditEvents[0]).toMatchObject({
      providerId: 'github',
      connectionId: 'c1',
      ok: true,
      toolName: expect.any(String),
    });
  });

  it('isolates an audit sink that throws — the run still completes', async () => {
    const adapter = new FakeAdapter({ tools: githubTools() });
    const runtime = createPluginRuntime({
      adapters: [adapter],
      listConnections: async () => [connection({ connectionId: 'c1' })],
      auditSink: () => {
        throw new Error(`audit exploded with ${GITHUB_PAT}`);
      },
      limits: { runTimeoutMs: 4_000, maxRetries: 0 },
    });

    const { result } = await runtime.orchestrate({
      owner: { ownerId: OWNER_A, requestId: 'resilience-audit-throw' },
      userMessage: INSPECT_MESSAGE,
    });
    expect(result.state).toBe('completed');
    expect(adapter.invocations.length).toBeGreaterThan(0);
  });

  it('bounds a hanging audit sink so executePlan still returns', async () => {
    const adapter = new FakeAdapter();
    const step: ExecutionPlanStep = {
      id: 'a',
      providerId: 'github',
      connectionId: 'c1',
      toolName: 'repos.get',
      label: 'Read repository',
      args: {},
      riskClass: 'read',
      requiresApproval: false,
      capabilities: ['repo.read'],
      dependsOn: [],
    };
    const plan: ExecutionPlan = {
      planId: 'p',
      traceId: 't',
      intent: 'test',
      steps: [step],
      stages: [['a']],
      needsClarification: false,
      rejected: [],
      createdAt: new Date(0).toISOString(),
    };
    const deps = {
      owner: { ownerId: OWNER_A, requestId: 'req' },
      adapters: new Map([[adapter.providerId, adapter]]),
      connections: new Map([['c1', connection({ connectionId: 'c1' })]]),
      gate: new ConcurrencyGate({ perOwner: 6, perProvider: 4 }),
      limits: { ...DEFAULT_EXECUTION_LIMITS, maxRetries: 0 },
      tracer: new ExecutionTracer('trace'),
      getCredential: async () => ({ ok: true as const, credential: { credentialHandle: 'h' } }),
      // Never resolves: the flush budget must cut the run loose.
      audit: () => new Promise<void>(() => {}),
    };

    const started = Date.now();
    const outcome = await executePlan(plan, deps);
    const elapsed = Date.now() - started;

    expect(outcome.succeeded).toBe(1);
    // AUDIT_FLUSH_BUDGET_MS (2.5 s) + slack — never an indefinite hang.
    expect(elapsed).toBeLessThan(4_000);
  });
});

describe('createToolExecutionAuditor', () => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: 'https://proj.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY,
  };
  const failureEvent: ToolExecutionAuditEvent = {
    ownerId: VALID_OWNER,
    providerId: 'github',
    connectionId: VALID_CONNECTION,
    stepId: 'step-1',
    toolName: 'repos.get',
    traceId: 'plg_1234',
    ok: false,
    durationMs: 10_000,
    attempts: 1,
    errorCode: 'TIMEOUT',
  };

  it('posts a credential-free row to kavora_plugin_connection_events', async () => {
    const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(null, { status: 201 }),
    );
    const auditor = createToolExecutionAuditor({
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await auditor(failureEvent);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]! as [string, RequestInit];
    expect(url).toBe('https://proj.supabase.co/rest/v1/kavora_plugin_connection_events');
    expect(init.method).toBe('POST');
    const body = JSON.parse(String(init.body)) as Record<string, unknown>[];
    expect(body).toEqual([
      {
        owner_id: VALID_OWNER,
        provider: 'github',
        connection_id: VALID_CONNECTION,
        event_type: 'tool_failed',
        error_code: 'TIMEOUT',
        tool_name: 'repos.get',
        duration_ms: 10_000,
        trace_id: 'plg_1234',
      },
    ]);
    const headers = init.headers as Record<string, string>;
    expect(headers.apikey).toBe(SERVICE_KEY);
    expect(headers.Authorization).toBe(`Bearer ${SERVICE_KEY}`);
    // The row itself never carries credential material.
    expect(JSON.stringify(body)).not.toContain(SERVICE_KEY);
  });

  it('maps successes to tool_executed with no error code', async () => {
    const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(null, { status: 201 }),
    );
    const auditor = createToolExecutionAuditor({
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await auditor({ ...failureEvent, ok: true, errorCode: undefined });

    const init = fetchImpl.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(String(init.body)) as Record<string, unknown>[];
    expect(body[0]!.event_type).toBe('tool_executed');
    expect(body[0]!.error_code).toBeUndefined();
  });

  it('swallows insert failures with scrubbed diagnostics only', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn(async () => {
      throw new Error(`connect ECONNREFUSED; Authorization: Bearer ${GITHUB_PAT}`);
    });
    const auditor = createToolExecutionAuditor({
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await expect(auditor(failureEvent)).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(errorSpy.mock.calls);
    expect(logged).toContain('[plugins.audit]');
    expect(logged).not.toContain(GITHUB_PAT);
    expect(logged).not.toContain(SERVICE_KEY);
  });

  it('bounds a hanging audit insert to its own timeout', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchImpl = vi.fn(
      (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
        }),
    );
    const auditor = createToolExecutionAuditor({
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
      timeoutMs: 60,
    });

    const started = Date.now();
    await auditor(failureEvent);
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('drops events that cannot be stored safely instead of sending them', async () => {
    const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(null, { status: 201 }),
    );
    const auditor = createToolExecutionAuditor({
      env,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    // Guest/test owner ids are not UUIDs and would violate the table's FK/CHECK.
    await auditor({ ...failureEvent, ownerId: OWNER_A });
    // Providers outside the table's CHECK are rejected too.
    await auditor({ ...failureEvent, providerId: 'generic-mcp' as never });
    // Non-UUID connection ids are nulled rather than sent.
    const row = buildToolExecutionAuditRow({ ...failureEvent, connectionId: 'c1' });
    expect(row).not.toBeNull();
    expect(row!.connection_id).toBeNull();

    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('is a no-op when Supabase persistence is unconfigured', async () => {
    const fetchImpl = vi.fn<(url: RequestInfo | URL, init?: RequestInit) => Promise<Response>>(
      async () => new Response(null, { status: 201 }),
    );
    const auditor = createToolExecutionAuditor({
      env: {},
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    await auditor(failureEvent);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('secret scrubbing', () => {
  it('masks tokens, envelopes, bearer headers and the encryption key in free text', () => {
    const text = [
      `Authorization: Bearer ${GITHUB_PAT}`,
      `refresh_token=v1:${'C'.repeat(40)}`,
      `KAVORA_PLUGIN_ENCRYPTION_KEY=${ENCRYPTION_KEY}`,
      'jwt eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.signature123',
      `sk-${'x'.repeat(30)}`,
      'https://api.example.test/hook?token=super-secret-value',
    ].join('\n');

    const scrubbed = scrubSecrets(text);
    expect(scrubbed).not.toContain(GITHUB_PAT);
    expect(scrubbed).not.toContain(`v1:${'C'.repeat(40)}`);
    expect(scrubbed).not.toContain(ENCRYPTION_KEY);
    expect(scrubbed).not.toContain('eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9');
    expect(scrubbed).not.toContain('sk-' + 'x'.repeat(30));
    expect(scrubbed).not.toContain('super-secret-value');
    expect(scrubbed).toContain('[REDACTED]');

    // Ordinary diagnostics survive scrubbing.
    expect(scrubSecrets('The provider call timed out after 10000ms')).toContain('10000ms');
    expect(scrubSecrets('error code PROVIDER_UNAVAILABLE')).toContain('PROVIDER_UNAVAILABLE');
  });

  it('scrubs structured error messages and masks sensitive detail keys', () => {
    const scrubbed = scrubStructuredError({
      code: 'PROVIDER_AUTH',
      message: `bad token ${GITHUB_PAT}`,
      retryable: false,
      details: { accessToken: GITHUB_PAT, limit: 64 },
    });
    expect(scrubbed.message).not.toContain(GITHUB_PAT);
    expect(scrubbed.details?.accessToken).toBe('[REDACTED]');
    expect(scrubbed.details?.limit).toBe(64);
    expect(scrubbed.code).toBe('PROVIDER_AUTH');
    expect(scrubbed.retryable).toBe(false);
  });
});

describe('audit migration posture', () => {
  const raw = readFileSync(
    'supabase/migrations/20261211003216_plugin_tool_execution_audit.sql',
    'utf8',
  );
  // Assert on executable SQL only — prose in comments may mention anything.
  const sql = raw.replace(/--[^\n]*/g, '');

  it('allows tool execution events without weakening grants or RLS', () => {
    expect(raw).toContain("'tool_executed'");
    expect(raw).toContain("'tool_failed'");
    expect(sql).toMatch(/add column if not exists tool_name/i);
    // No new grants of any kind; nothing for anon/authenticated/public.
    expect(sql).not.toMatch(/\bgrant\b/i);
    expect(sql).not.toMatch(/security\s+definer/i);
    expect(sql).not.toMatch(/drop\s+table/i);
    expect(sql).toMatch(/\bbegin;/i);
    expect(sql).toMatch(/\bcommit;/i);
  });

  it('keeps the base migration RLS and append-only posture intact', () => {
    const base = readFileSync('supabase/migrations/20261206120000_plugin_connections.sql', 'utf8');
    expect(base).toMatch(
      /alter\s+table\s+public\.kavora_plugin_connection_events\s+enable\s+row\s+level\s+security/i,
    );
    expect(base).toMatch(
      /alter\s+table\s+public\.kavora_plugin_connection_events\s+force\s+row\s+level\s+security/i,
    );
    const grant = base.match(
      /grant\s+([^;]+)\s+on\s+table\s+public\.kavora_plugin_connection_events\s+to\s+service_role\s*;/i,
    );
    expect(grant).not.toBeNull();
    expect(grant![1]!.toLowerCase()).not.toContain('update');
  });
});

vi.setConfig({ testTimeout: 20_000 });
