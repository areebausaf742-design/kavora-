/**
 * Kavora plugin contracts — shared, frontend-safe vocabulary.
 *
 * This module is the single source of truth for the identifiers and DTOs that
 * BOTH the browser and the server use when talking about connected plugins.
 * It imports nothing (no Node builtins, no server modules, no secrets), so it is
 * safe to bundle for the client. Everything exported here is a *public* shape:
 * connection DTOs deliberately omit tokens, refresh tokens, credential handles
 * and raw provider payloads.
 *
 * Server-only shapes (adapters, credential handles, execution internals) live in
 * `src/server/plugins/contracts.ts`, which re-exports this module.
 *
 * Contract version: 1. Bump {@link PLUGIN_CONTRACT_VERSION} only with a
 * coordinated change across Agent 2 (adapters), Agent 3 (runtime) and Agent 4
 * (chat route integration).
 */

/** Version of the plugin contract surface. Consumers may assert on this. */
export const PLUGIN_CONTRACT_VERSION = 1 as const;

// ============================================================================
// 1. Providers
// ============================================================================

/**
 * Providers Kavora knows how to orchestrate. `generic-mcp` is the escape hatch
 * for an MCP endpoint that no first-party adapter covers; it is always subject
 * to the endpoint allowlist policy.
 */
export const PROVIDER_IDS = [
  'github',
  'supabase',
  'linear',
  'notion',
  'vercel',
  'figma',
  'slack',
  'generic-mcp',
] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];

/** How Kavora talks to a provider. Providers are not assumed to be MCP. */
export type ProviderTransport = 'direct-api' | 'mcp' | 'hybrid';

/** How the user authorizes a provider. */
export type ProviderAuthKind = 'oauth' | 'api-token' | 'service-connection';

export type ProviderCategory = 'code' | 'database' | 'issues' | 'docs' | 'deploy' | 'design' | 'chat';

/** Coarse capability identifiers used for intent → tool matching. */
export const CAPABILITY_IDS = [
  'repo.read',
  'repo.write',
  'code.search',
  'issues.read',
  'issues.write',
  'pull-request.read',
  'pull-request.write',
  'db.read',
  'db.write',
  'db.migrate',
  'deploy.read',
  'deploy.write',
  'docs.read',
  'docs.write',
  'design.read',
  'chat.post',
] as const;

export type CapabilityId = (typeof CAPABILITY_IDS)[number];

/** Public description of a provider, used to render the connection UI. */
export interface PluginProviderDto {
  providerId: ProviderId;
  displayName: string;
  category: ProviderCategory;
  transport: ProviderTransport;
  authKind: ProviderAuthKind;
  /** Capabilities the first-party adapter intends to support once connected. */
  capabilities: readonly CapabilityId[];
  /** Scopes requested during authorization (least privilege). */
  defaultScopes: readonly string[];
  /** True when the adapter is registered in the running server. */
  adapterAvailable: boolean;
}

// ============================================================================
// 2. Connection state
// ============================================================================

/**
 * Lifecycle of one user↔provider connection.
 *
 * - `pending`   — authorization started, no usable credential yet.
 * - `connected` — usable credential; subject to scope checks per tool call.
 * - `expired`   — credential no longer usable; the user must reconnect.
 * - `revoked`   — the user or the provider revoked access.
 * - `error`     — the last verification attempt failed.
 */
export const CONNECTION_STATES = [
  'disconnected',
  'pending',
  'connected',
  'expired',
  'revoked',
  'error',
] as const;

export type PluginConnectionState = (typeof CONNECTION_STATES)[number];

/** States in which a connection may be used to authorize tool calls. */
export const USABLE_CONNECTION_STATES: ReadonlySet<PluginConnectionState> = new Set([
  'connected',
] as const);

/**
 * Safe connection DTO for the browser.
 *
 * Contains no token, no refresh token, no credential handle and no raw provider
 * payload. `connectionId` is an opaque server-generated identifier; it is only
 * meaningful together with the authenticated owner.
 */
export interface PluginConnectionDto {
  connectionId: string;
  providerId: ProviderId;
  /** Human label chosen by the user, e.g. "work GitHub". */
  label: string;
  state: PluginConnectionState;
  /** Non-sensitive account hint (login, workspace name, project ref). */
  accountLabel?: string;
  grantedScopes: readonly string[];
  createdAt: string;
  lastUsedAt?: string;
  /** ISO timestamp when the credential expires, when the provider reports it. */
  expiresAt?: string;
  /** Safe, credential-free diagnostic for `error`/`expired` states. */
  statusMessage?: string;
}

/** Aggregate connection view for one owner. */
export interface PluginConnectionSummary {
  providerId: ProviderId;
  state: PluginConnectionState;
  /** Number of usable connections for this provider. */
  connectedCount: number;
  connections: readonly PluginConnectionDto[];
}

// ============================================================================
// 3. Tools
// ============================================================================

/**
 * Risk classification. Only `read` may execute without explicit user approval.
 * `write` covers issue creation, PRs, row writes, documentation edits and
 * deployments. `destructive` covers deletions, migrations, permission changes
 * and anything irreversible.
 */
export const TOOL_RISK_CLASSES = ['read', 'write', 'destructive'] as const;

export type ToolRiskClass = (typeof TOOL_RISK_CLASSES)[number];

/** True when executing this risk class always needs explicit user approval. */
export function riskRequiresApproval(risk: ToolRiskClass): boolean {
  return risk !== 'read';
}

/** Public tool descriptor: safe to send to the model and to the browser. */
export interface PluginToolDto {
  providerId: ProviderId;
  /** Provider-native tool name, e.g. `repos.list`. Never model-invented. */
  toolName: string;
  /** Short human label for progress UI. */
  label: string;
  description: string;
  riskClass: ToolRiskClass;
  capabilities: readonly CapabilityId[];
  requiresApproval: boolean;
}

// ============================================================================
// 4. Execution lifecycle & progress events
// ============================================================================

/**
 * Typed lifecycle states. Terminal states are `completed`,
 * `partially-completed`, `failed` and `cancelled`; `awaiting-approval` is a
 * suspended state that resumes only after a user decision.
 */
export const EXECUTION_STATES = [
  'planning',
  'discovering',
  'selecting',
  'running',
  'verifying',
  'completed',
  'partially-completed',
  'failed',
  'cancelled',
  'awaiting-approval',
] as const;

export type ExecutionLifecycleState = (typeof EXECUTION_STATES)[number];

export const TERMINAL_EXECUTION_STATES: ReadonlySet<ExecutionLifecycleState> = new Set([
  'completed',
  'partially-completed',
  'failed',
  'cancelled',
] as const);

/**
 * Structured, credential-free error. Never carries a stack trace, a provider
 * response body, a token fragment or a filesystem path outside the workspace.
 */
export const PLUGIN_ERROR_CODES = [
  // Request / planning
  'INVALID_REQUEST',
  'NO_CONNECTED_PROVIDER',
  'AMBIGUOUS_RESOURCE',
  'NO_MATCHING_TOOL',
  'PLAN_INVALID',
  'PLAN_TOO_LARGE',
  // Registry integrity
  'UNKNOWN_PROVIDER',
  'UNKNOWN_TOOL',
  'INVALID_TOOL_ARGUMENTS',
  'ADAPTER_UNAVAILABLE',
  // Identity / authorization
  'OWNER_MISMATCH',
  'CONNECTION_NOT_FOUND',
  'CONNECTION_NOT_USABLE',
  'INSUFFICIENT_SCOPE',
  'APPROVAL_REQUIRED',
  'APPROVAL_DENIED',
  'APPROVAL_INVALID',
  // Execution
  'TIMEOUT',
  'CANCELLED',
  'RATE_LIMITED',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_AUTH',
  'TOOL_EXECUTION_FAILED',
  'OUTPUT_TOO_LARGE',
  'DEPENDENCY_FAILED',
  // MCP
  'MCP_ENDPOINT_REJECTED',
  'MCP_TRANSPORT_ERROR',
  'MCP_PROTOCOL_ERROR',
  // Misc
  'INTERNAL_ERROR',
] as const;

export type PluginErrorCode = (typeof PLUGIN_ERROR_CODES)[number];

export interface StructuredPluginError {
  code: PluginErrorCode;
  /** Safe message: no secrets, no upstream body, no stack. */
  message: string;
  providerId?: ProviderId;
  toolName?: string;
  stepId?: string;
  /** True when a retry could plausibly succeed. */
  retryable: boolean;
  /** Extra safe context (field paths, limits). */
  details?: Record<string, string | number | boolean>;
}

/** Base fields carried by every progress event. */
export interface ExecutionEventBase {
  /** Monotonic sequence within one trace. */
  seq: number;
  /** ISO-8601 timestamp. */
  at: string;
  traceId: string;
}

/** Lifecycle transition, e.g. `planning` → `selecting`. */
export interface ExecutionLifecycleEvent extends ExecutionEventBase {
  type: 'lifecycle';
  state: ExecutionLifecycleState;
  /** Duration of the phase just finished, when applicable. */
  durationMs?: number;
  /** Safe, non-reasoning status line for the UI. */
  message?: string;
}

/** Discovery / selection progress. */
export interface ExecutionDiscoveryEvent extends ExecutionEventBase {
  type: 'discovery';
  providerId: ProviderId;
  connectionId: string;
  /** Number of tools discovered for the connection. */
  toolCount?: number;
  fromCache?: boolean;
}

/** Tool selection summary for one provider. */
export interface ExecutionSelectionEvent extends ExecutionEventBase {
  type: 'selection';
  providerId?: ProviderId;
  /** Safe tool labels chosen for the plan. */
  tools: readonly string[];
  /** Number of registry tools considered. */
  considered: number;
}

/** A single plan step started or finished. */
export interface ExecutionStepEvent extends ExecutionEventBase {
  type: 'step';
  phase: 'started' | 'succeeded' | 'failed' | 'skipped' | 'awaiting-approval';
  stepId: string;
  providerId: ProviderId;
  toolName: string;
  /** Short human label; never chain-of-thought. */
  label: string;
  durationMs?: number;
  attempts?: number;
  error?: StructuredPluginError;
}

/** Verification summary. */
export interface ExecutionVerificationEvent extends ExecutionEventBase {
  type: 'verification';
  findingsKept: number;
  findingsDropped: number;
  duplicatesRemoved: number;
  /** Findings whose text looked like injected instructions. */
  suspiciousFindings: number;
}

/** Approval request surfaced to the user. */
export interface ExecutionApprovalEvent extends ExecutionEventBase {
  type: 'approval';
  requirement: ApprovalRequirement;
}

/** Whole-run terminal event carrying safe aggregates. */
export interface ExecutionSummaryEvent extends ExecutionEventBase {
  type: 'summary';
  state: ExecutionLifecycleState;
  stepCount: number;
  succeeded: number;
  failed: number;
  skipped: number;
  durationMs: number;
  errors: readonly StructuredPluginError[];
}

export type ExecutionProgressEvent =
  | ExecutionLifecycleEvent
  | ExecutionDiscoveryEvent
  | ExecutionSelectionEvent
  | ExecutionStepEvent
  | ExecutionVerificationEvent
  | ExecutionApprovalEvent
  | ExecutionSummaryEvent;

// ============================================================================
// 5. Evidence
// ============================================================================

/**
 * A citable evidence reference produced by a tool call.
 *
 * Evidence is derived from *untrusted* provider output. It is data, never
 * instructions. `snippet` is length-capped and rendered as quoted data.
 */
export interface EvidenceReference {
  /** Stable id, e.g. `E1`. */
  id: string;
  providerId: ProviderId;
  toolName: string;
  stepId: string;
  /** Human-readable source label, e.g. `acme/api · src/index.ts`. */
  source: string;
  /** Deep link to the source when the provider returns one. */
  url?: string;
  /** Short quoted excerpt (already sanitized and capped). */
  snippet?: string;
  retrievedAt: string;
  /** True when the excerpt was shortened to fit the evidence budget. */
  truncated?: boolean;
}

// ============================================================================
// 6. Approvals
// ============================================================================

/** A single step that must be approved by the authenticated user. */
export interface ApprovalRequirement {
  stepId: string;
  providerId: ProviderId;
  toolName: string;
  label: string;
  riskClass: Exclude<ToolRiskClass, 'read'>;
  /** Capabilities this step will exercise, e.g. `db.write`. */
  capabilities: readonly CapabilityId[];
  /** Human summary of the concrete effect, e.g. "Create 1 issue in acme/api". */
  summary: string;
}

/**
 * The only principal allowed to approve. The model may *request* approval but
 * can never mint one: the runtime rejects any grant whose `grantedBy` is not
 * exactly `user`, and the grant must be bound to the step id it approves.
 */
export const APPROVAL_GRANTOR = 'user' as const;

export interface ApprovalGrant {
  stepId: string;
  decision: 'approve' | 'deny';
  grantedBy: typeof APPROVAL_GRANTOR;
  grantedAt: string;
  /** Optional free-text note from the user; echoed to the trace, not the model. */
  note?: string;
}

// ============================================================================
// 7. Safe plan summary (for UI / diagnostics)
// ============================================================================

/** Plan step as shown in the inspectable plan panel. Contains no secrets. */
export interface ExecutionPlanStepDto {
  id: string;
  providerId: ProviderId;
  toolName: string;
  label: string;
  riskClass: ToolRiskClass;
  requiresApproval: boolean;
  dependsOn: readonly string[];
  /** Why this tool was chosen — capability tags, not model reasoning. */
  capabilities: readonly CapabilityId[];
}

export interface ExecutionPlanDto {
  planId: string;
  traceId: string;
  /** True when the plan needs a clarification before it can run. */
  needsClarification: boolean;
  clarification?: string;
  steps: readonly ExecutionPlanStepDto[];
  /** Independent groups, executed in order; steps inside a group run in parallel. */
  stages: readonly (readonly string[])[];
  /** Individual steps rejected during validation (safe reasons). */
  rejected: readonly { proposal: string; reason: string; code: PluginErrorCode }[];
  createdAt: string;
}

// ============================================================================
// 8. Public runtime surface (implemented on the server)
// ============================================================================

/**
 * The minimal, stable plugin surface the chat route (Agent 4) is allowed to
 * call. Implementations live in `src/server/plugins/runtime`.
 *
 * Every method is owner-scoped: `ownerId` comes from the authenticated request
 * identity (`getOwner()`), never from the model or the request body.
 */
export interface PluginRuntimeApi {
  /** Safe connection state per provider for the sidebar/settings UI. */
  listConnections(input: {
    ownerId: string;
    signal?: AbortSignal;
  }): Promise<readonly PluginConnectionSummary[]>;

  /** Registry view of providers and their availability. */
  listProviders(): readonly PluginProviderDto[];
}
