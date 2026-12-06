/**
 * Execution planning.
 *
 * Turns ranked candidates into a bounded, inspectable plan:
 *  - candidates are grouped by connection so one repository is inspected once,
 *  - a step whose capability depends on a prior step's result is serialized
 *    (`dependsOn`), everything else is parallel,
 *  - stages are computed topologically and every proposed step is re-validated
 *    against the registry, ownership, schema and policy before it becomes
 *    executable.
 *
 * The planner cannot be talked into inventing a tool: a proposal whose provider,
 * connection or tool name is not in the registry is *rejected* and listed in
 * `rejected` with a safe reason.
 */
import type {
  CapabilityId,
  ExecutionPlan,
  ExecutionPlanStep,
  PluginAdapterTool,
  PluginErrorCode,
  PluginProviderDto,
  PluginToolRegistryView,
  ProposedPlan,
  ProposedPlanStep,
  ProviderId,
  ServerConnectionIdentity,
  StructuredPluginError,
} from '@/server/plugins/contracts';
import { computeDagStages } from '@/server/orchestrator/dag-runner';
import { validateToolArguments } from '@/server/plugins/registry/schema';
import { classifyRisk } from '@/server/plugins/registry/risk';
import { evaluateStepPolicy } from '@/server/plugins/policy/policy';
import { MAX_PLAN_STEPS, type SelectionCandidate } from './selector';
import type { IntentAnalysis } from './intent';

export interface PlanContext {
  planId: string;
  traceId: string;
  intent: IntentAnalysis;
  /** Registry views keyed by connection id, for this owner only. */
  viewsByConnection: ReadonlyMap<string, PluginToolRegistryView>;
  /** Owner-verified identities keyed by connection id. */
  connections: ReadonlyMap<string, ServerConnectionIdentity>;
  providers: readonly PluginProviderDto[];
  approvals: readonly import('@/features/plugins/contracts').ApprovalGrant[];
  ownerId: string;
  maxSteps?: number;
  now: () => number;
}

export interface PlanOutcome {
  plan: ExecutionPlan;
  /** Eligible steps that will actually run. */
  runnable: readonly ExecutionPlanStep[];
  /** Steps blocked only by a missing approval (a grant would unblock them). */
  awaitingApproval: readonly ExecutionPlanStep[];
}

function stepLabel(tool: PluginAdapterTool): string {
  return tool.label || tool.toolName;
}

/** Tools whose output feeds a dependent step usually take an id/name from it. */
function dependencyArgumentFor(
  tool: PluginAdapterTool,
  upstream: PluginAdapterTool,
): Record<string, unknown> | undefined {
  const properties = tool.inputSchema.properties ?? {};
  const idLike = Object.keys(properties).find((key) =>
    /(^|_)(id|number|name|key|ref)$/i.test(key),
  );
  if (!idLike) return undefined;
  const upstreamHasPayload = ['identifier', 'number', 'id', 'name', 'ref', 'key'].some(
    (key) => key in (upstream.inputSchema.properties ?? {}),
  );
  if (!upstreamHasPayload) return undefined;
  // The value is bound at execution time from the upstream result; a literal
  // placeholder would be wrong. Mark it as a binding.
  return { [idLike]: `\${${upstream.toolName}}` };
}

/**
 * Build proposals from selected candidates. Two candidates for the same
 * connection where one is a *narrower* read of the same data are collapsed to the
 * higher-scoring one; candidates for different connections stay independent.
 */
export function proposeFromCandidates(
  intent: IntentAnalysis,
  candidates: readonly SelectionCandidate[],
  maxSteps: number,
): { steps: ProposedPlanStep[]; rejected: { proposal: string; reason: string; code: PluginErrorCode }[] } {
  const steps: ProposedPlanStep[] = [];
  const rejected: { proposal: string; reason: string; code: PluginErrorCode }[] = [];
  const seenToolPerConnection = new Set<string>();
  const primaryByConnection = new Map<string, { candidate: SelectionCandidate; stepId: string }>();

  for (const candidate of candidates) {
    const key = `${candidate.connectionId}\u0000${candidate.tool.toolName}`;
    if (seenToolPerConnection.has(key)) continue;
    if (steps.length >= maxSteps) {
      rejected.push({
        proposal: `${candidate.providerId}.${candidate.tool.toolName}`,
        reason: 'Plan step ceiling reached.',
        code: 'PLAN_TOO_LARGE',
      });
      continue;
    }
    seenToolPerConnection.add(key);

    const primary = primaryByConnection.get(candidate.connectionId);
    const stepId = `step-${steps.length + 1}`;
    const dependsOn: string[] = [];
    // A write step depends on the primary read for the same connection; two
    // independent reads for the same connection do not depend on each other.
    if (primary && candidate.tool.riskClass !== 'read' && primary.candidate.tool.riskClass === 'read') {
      dependsOn.push(primary.stepId);
    }
    if (!primary) {
      primaryByConnection.set(candidate.connectionId, { candidate, stepId });
    }

    steps.push({
      id: stepId,
      providerId: candidate.providerId,
      connectionId: candidate.connectionId,
      toolName: candidate.tool.toolName,
      args: dependencyArgumentFor(candidate.tool, primary?.candidate.tool ?? candidate.tool) ?? {},
      dependsOn,
      rationale: candidate.matchedCapabilities.join(',') || 'provider-hint',
    });
  }

  if (intent.wantsMutation && steps.length === 0) {
    rejected.push({
      proposal: 'mutation-request',
      reason: 'No write-capable tool matched the request; nothing was changed.',
      code: 'NO_MATCHING_TOOL',
    });
  }

  return { steps, rejected };
}

/**
 * Validate every proposal against the real registry and produce the executable
 * plan. Errors here are per-step: one bad proposal never fails the whole plan,
 * it is rejected and the rest can still run.
 */
export function buildPlan(context: PlanContext, proposal: ProposedPlan): PlanOutcome {
  const maxSteps = Math.min(context.maxSteps ?? MAX_PLAN_STEPS, MAX_PLAN_STEPS);
  const runnable: ExecutionPlanStep[] = [];
  const awaitingApproval: ExecutionPlanStep[] = [];
  const rejected: ExecutionPlan['rejected'][number][] = [];
  const proposalById = new Map(proposal.steps.map((step) => [step.id, step]));

  const proposals = proposal.steps.slice(0, maxSteps);
  for (const step of proposal.steps.slice(maxSteps)) {
    rejected.push({
      proposal: `${step.providerId}.${step.toolName}`,
      reason: 'Plan step ceiling reached.',
      code: 'PLAN_TOO_LARGE',
    });
  }

  for (const proposed of proposals) {
    const reject = (code: PluginErrorCode, reason: string) =>
      rejected.push({
        proposal: `${proposed.providerId}.${proposed.toolName}`,
        reason,
        code,
      });

    const connection = context.connections.get(proposed.connectionId);
    if (!connection) {
      reject('CONNECTION_NOT_FOUND', 'Proposed connection is not registered for this owner.');
      continue;
    }
    if (connection.ownerId !== context.ownerId) {
      reject('OWNER_MISMATCH', 'Proposed connection belongs to a different owner.');
      continue;
    }
    if (connection.providerId !== proposed.providerId) {
      reject('UNKNOWN_PROVIDER', 'Connection provider does not match the proposed provider.');
      continue;
    }
    const view = context.viewsByConnection.get(proposed.connectionId);
    const tool = view?.tools.find((candidate) => candidate.toolName === proposed.toolName);
    if (!tool) {
      reject('UNKNOWN_TOOL', 'Tool is not present in this connection\'s discovered tools.');
      continue;
    }

    const validation = validateToolArguments(tool.inputSchema, proposed.args);
    if (!validation.ok) {
      reject(
        'INVALID_TOOL_ARGUMENTS',
        `Invalid arguments: ${validation.issues
          .slice(0, 3)
          .map((issue) => `${issue.path || 'args'} ${issue.message}`)
          .join('; ')}`,
      );
      continue;
    }

    const riskClass = classifyRisk({
      toolName: tool.toolName,
      declaredRisk: tool.riskClass,
      capabilities: tool.capabilities,
      readOnly: tool.readOnly,
    });

    const policy = evaluateStepPolicy(
      {
        owner: { ownerId: context.ownerId, requestId: context.traceId },
        grantedScopes: connection.grantedScopes,
        connectionOwnerId: connection.ownerId,
        approvals: context.approvals,
      },
      {
        stepId: proposed.id,
        connectionId: proposed.connectionId,
        providerId: proposed.providerId,
        toolName: proposed.toolName,
        tool: { ...tool, riskClass },
      },
    );

    if (!policy.allow) {
      if (policy.error.code === 'APPROVAL_REQUIRED') {
        // Keep the step: the user can still approve it and see it in the plan.
        awaitingApproval.push({
          id: proposed.id,
          providerId: proposed.providerId,
          connectionId: proposed.connectionId,
          toolName: proposed.toolName,
          label: stepLabel(tool),
          args: validation.value,
          riskClass,
          requiresApproval: true,
          capabilities: tool.capabilities,
          dependsOn: [...proposed.dependsOn],
        });
        continue;
      }
      reject(policy.error.code, policy.error.message);
      continue;
    }

    runnable.push({
      id: proposed.id,
      providerId: proposed.providerId,
      connectionId: proposed.connectionId,
      toolName: proposed.toolName,
      label: stepLabel(tool),
      args: validation.value,
      riskClass,
      requiresApproval: policy.requiresApproval,
      capabilities: tool.capabilities,
      dependsOn: [...proposed.dependsOn],
    });
  }

  const allSteps = [...runnable, ...awaitingApproval];
  const ids = new Set(allSteps.map((step) => step.id));
  // Drop dependencies on steps that were rejected or are awaiting approval:
  // a runnable step must never wait on something that will not run.
  const runnableIds = new Set(runnable.map((step) => step.id));
  const normalized = allSteps.map((step) => ({
    ...step,
    dependsOn: step.dependsOn.filter((dep) => ids.has(dep) && runnableIds.has(dep)),
  }));

  const runnableNormalized = normalized.filter((step) => runnableIds.has(step.id));

  let stages: string[][] = [];
  if (runnableNormalized.length > 0) {
    try {
      stages = computeDagStages(
        runnableNormalized.map((step) => ({ id: step.id, dependsOn: step.dependsOn })),
      );
    } catch {
      // A cycle should be impossible (dependencies are only ever backward
      // references), but a planner must not crash on hostile input: fall back to
      // strict sequential execution, which is always correct.
      stages = runnableNormalized.map((step) => [step.id]);
    }
  }

  // Only report steps that survived as proposals in the public plan.
  const publicSteps = normalized.filter(
    (step) => proposalById.has(step.id) || runnableIds.has(step.id),
  );

  const plan: ExecutionPlan = {
    planId: context.planId,
    traceId: context.traceId,
    intent: context.intent.text,
    steps: publicSteps,
    stages,
    needsClarification: false,
    rejected,
    createdAt: new Date(context.now()).toISOString(),
  };

  return { plan, runnable: runnableNormalized, awaitingApproval };
}

/** Build a plan that asks the user a question instead of guessing. */
export function clarificationPlan(
  context: Omit<PlanContext, 'approvals'>,
  question: string,
  rejected: readonly { proposal: string; reason: string; code: PluginErrorCode }[] = [],
): ExecutionPlan {
  return {
    planId: context.planId,
    traceId: context.traceId,
    intent: context.intent.text,
    steps: [],
    stages: [],
    needsClarification: true,
    clarification: question,
    rejected,
    createdAt: new Date(context.now()).toISOString(),
  };
}

/** Convert server plan steps into the public DTO step list. */
export function toPlanDtoSteps(steps: readonly ExecutionPlanStep[]) {
  return steps.map((step) => ({
    id: step.id,
    providerId: step.providerId,
    toolName: step.toolName,
    label: step.label,
    riskClass: step.riskClass,
    requiresApproval: step.requiresApproval,
    dependsOn: step.dependsOn,
    capabilities: step.capabilities,
  }));
}

/** Unused-import guard: keeps the capability type meaningful in this module. */
export type PlannerCapability = CapabilityId;
export type PlannerProvider = ProviderId;
export type PlannerError = StructuredPluginError;
