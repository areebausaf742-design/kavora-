/**
 * Public entry point for the plugin runtime.
 *
 * Agent 4 imports ONLY from this module:
 *
 * ```ts
 * import { createPluginRuntime } from '@/server/plugins/runtime';
 *
 * const runtime = createPluginRuntime({ adapters: listAdapters() });
 * const { result, events } = await runtime.orchestrate({ owner, userMessage, signal });
 * ```
 *
 * Nothing here performs I/O at import time, reads environment secrets, or
 * registers global state. The chat route must construct the runtime once per
 * process (or per request with a shared registry) and call `shutdown()` on stop.
 */
export {
  createPluginRuntime,
  DEFAULT_EXECUTION_LIMITS,
  MAX_PROMPT_BLOCK_CHARS,
  type CreateRuntimeOptions,
} from './orchestrator';
export { ExecutionTracer, traceError, type ExecutionEventSink } from './tracing';
export { ConcurrencyGate, Semaphore, parallelMap } from './limiter';
export {
  toModelTools,
  MAX_MODEL_TOOLS,
  type ModelTool,
  type ModelToolParameters,
} from './model-tools';
export { executePlan, bindDependencyArgs } from './executor';
export { createAdapterCredentialResolver, type CredentialResolver } from './credentials';
export {
  createToolExecutionAuditor,
  buildToolExecutionAuditRow,
  type ToolExecutionAuditEvent,
  type ToolExecutionAuditSink,
  type ToolExecutionAuditorOptions,
} from './audit';
export {
  scrubSecrets,
  scrubStructuredError,
  scrubLogFields,
  safeErrorDescription,
  REDACTED,
} from './redact';
export {
  buildPromptBlock,
  extractFindings,
  dedupeFindings,
  looksLikeInjection,
  boundEvidence,
  MAX_FINDINGS,
} from './verification';
export { PluginToolRegistry, PROVIDER_CATALOG } from '@/server/plugins/registry/registry';
export { classifyRisk } from '@/server/plugins/registry/risk';
export { validateToolArguments, toPlainJson } from '@/server/plugins/registry/schema';
export { routeRequest } from '@/server/plugins/routing/router';
export { analyzeIntent } from '@/server/plugins/routing/intent';
export { selectTools } from '@/server/plugins/routing/selector';
export { validateMcpEndpoint, isBlockedHostname } from '@/server/plugins/mcp/endpoint-policy';
export { McpSessionPool } from '@/server/plugins/mcp/session';
export { GenericMcpAdapter } from '@/server/plugins/mcp/adapter';

export type {
  PluginOrchestratorRuntime,
  PluginOrchestrateInput,
  PluginOrchestrateResult,
  PluginDiscoverySnapshot,
  PluginInvokeInput,
  PluginRunResult,
  PluginProviderAdapter,
  PluginExecutionLimits,
  ExecutionPlan,
  StructuredPluginError,
} from '@/server/plugins/contracts';
