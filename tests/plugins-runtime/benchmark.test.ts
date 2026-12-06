/**
 * Measured micro-benchmarks for the plugin runtime. These print numbers used in
 * docs/plugins/ORCHESTRATION.md. Kept as a test so the measurements are
 * reproducible with `npx vitest run tests/plugins-runtime/benchmark.test.ts`.
 */
import { describe, it } from 'vitest';
import { executePlan } from '@/server/plugins/runtime/executor';
import { ConcurrencyGate } from '@/server/plugins/runtime/limiter';
import { ExecutionTracer } from '@/server/plugins/runtime/tracing';
import { DEFAULT_EXECUTION_LIMITS } from '@/server/plugins/runtime/orchestrator';
import { routeRequest } from '@/server/plugins/routing/router';
import { analyzeIntent } from '@/server/plugins/routing/intent';
import { selectTools } from '@/server/plugins/routing/selector';
import { PROVIDER_CATALOG } from '@/server/plugins/registry/registry';
import { createPluginRuntime } from '@/server/plugins/runtime';
import { FakeAdapter, OWNER_A, connection, githubTools } from './fixtures';
import type { ExecutionPlan, ExecutionPlanStep } from '@/server/plugins/contracts';

const providers = PROVIDER_CATALOG.map((entry) => ({ ...entry, adapterAvailable: true }));
function step(id: string): ExecutionPlanStep {
  return { id, providerId: 'github', connectionId: 'c1', toolName: `tool.${id}`, label: id, args: {}, riskClass: 'read', requiresApproval: false, capabilities: ['repo.read'], dependsOn: [] };
}
function plan(steps: ExecutionPlanStep[], stages: string[][]): ExecutionPlan {
  return { planId: 'p', traceId: 't', intent: 'i', steps, stages, needsClarification: false, rejected: [], createdAt: '' };
}
function deps(adapter: FakeAdapter) {
  return { owner: { ownerId: OWNER_A, requestId: 'r' }, adapters: new Map([[adapter.providerId, adapter]]), connections: new Map([['c1', connection({ connectionId: 'c1' })]]), gate: new ConcurrencyGate({ perOwner: 6, perProvider: 4 }), limits: { ...DEFAULT_EXECUTION_LIMITS }, tracer: new ExecutionTracer('t'), getCredential: async () => ({ ok: true as const, credential: { credentialHandle: 'h' } }) };
}
const median = (values: number[]) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];

describe('measured performance', () => {
  it('reports selection + planning cost without network', () => {
    const intent = analyzeIntent('Inspect acme/api and identify all important problems in the code');
    const view = { provider: providers[0], connectionId: 'c1', tools: githubTools(), discoveredAt: 0, fromCache: false };
    const samples: number[] = [];
    for (let i = 0; i < 200; i++) {
      const start = performance.now();
      selectTools({ intent, views: [view], providers });
      routeRequest({ ownerId: OWNER_A, traceId: 't', planId: 'p', providers, approvals: [], userMessage: 'Inspect acme/api and identify all important problems in the code', views: [view], connections: new Map([['c1', connection({ connectionId: 'c1' })]]) });
      samples.push(performance.now() - start);
    }
    console.log(`[bench] select+plan median=${median(samples).toFixed(2)}ms p95=${samples.sort((a,b)=>a-b)[Math.floor(samples.length*0.95)].toFixed(2)}ms`);
  });

  it('reports serial vs parallel execution with 60ms provider latency', async () => {
    const latency = 60;
    const serialAdapter = new FakeAdapter({ latencyMs: latency });
    const s0 = performance.now();
    await executePlan(plan([step('a'), step('b'), step('c')], [['a'], ['b'], ['c']]), deps(serialAdapter));
    const serialMs = performance.now() - s0;
    const parallelAdapter = new FakeAdapter({ latencyMs: latency });
    const p0 = performance.now();
    await executePlan(plan([step('a'), step('b'), step('c')], [['a', 'b', 'c']]), deps(parallelAdapter));
    const parallelMs = performance.now() - p0;
    console.log(`[bench] 3 steps @${latency}ms serial=${serialMs.toFixed(0)}ms parallel=${parallelMs.toFixed(0)}ms speedup=${(serialMs/parallelMs).toFixed(2)}x`);
  });

  it('reports cold vs cached discovery cost', async () => {
    const adapter = new FakeAdapter({ tools: githubTools(), discoverLatencyMs: 15 });
    const runtime = createPluginRuntime({ adapters: [adapter], listConnections: async () => [connection({ connectionId: 'c1', grantedScopes: ['repo','repo:read','code:read'] })] });
    const t0 = performance.now();
    await runtime.orchestrate({ owner: { ownerId: OWNER_A, requestId: '1' }, userMessage: 'Inspect acme/api for problems in the code' });
    const cold = performance.now() - t0;
    const t1 = performance.now();
    await runtime.orchestrate({ owner: { ownerId: OWNER_A, requestId: '2' }, userMessage: 'Inspect acme/api for problems in the code' });
    const warm = performance.now() - t1;
    console.log(`[bench] discovery cold=${cold.toFixed(1)}ms warm=${warm.toFixed(1)}ms`);
  });
});
