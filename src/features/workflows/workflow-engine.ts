/**
 * Kavora Pipelines — deterministic multi-step autonomous workflow engine.
 *
 * A workflow is an ordered list of DAG steps. Each step receives the operator
 * objective plus a compact digest of every prior step output ("chaining"), then
 * produces a structured Markdown section. Telemetry is aggregated per step and
 * across the run, and the joined sections form one unified deliverable artifact.
 *
 * The engine is intentionally deterministic and provider-independent so the
 * studio can be exercised in tests and offline demos without network access.
 */

import { estimateMarkdownTokens } from '@/lib/token-estimator';
import type { ModelId } from '@/lib/ai/types';

export type WorkflowModelId = ModelId;
export type StepStatus = 'idle' | 'running' | 'completed';
export type StepKind = 'analysis' | 'architecture' | 'implementation' | 'audit';

export interface WorkflowStepBlueprint {
  /** Two-digit display index, e.g. "01". */
  index: string;
  title: string;
  modelId: WorkflowModelId;
  kind: StepKind;
  instructions: string;
  /** Heading the step contributes to the unified deliverable. */
  heading: string;
  /** Baseline generation latency, used to derive deterministic telemetry. */
  baseLatencyMs: number;
}

export interface WorkflowTemplate {
  id: string;
  title: string;
  tagline: string;
  category: string;
  objective: string;
  steps: WorkflowStepBlueprint[];
}

export interface WorkflowStepResult {
  index: string;
  title: string;
  modelId: WorkflowModelId;
  status: Extract<StepStatus, 'completed'>;
  instructions: string;
  output: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  durationMs: number;
  /** Number of prior step outputs folded into this step's prompt. */
  chainedFrom: number;
}

export interface WorkflowRunMetrics {
  stepCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  /** Sum of every step's generation latency. */
  totalDurationMs: number;
  averageDurationMs: number;
  /** Measured wall-clock time for the whole pass (orchestration overhead included). */
  elapsedMs: number;
  tokensPerSecond: number;
  modelsUsed: WorkflowModelId[];
}

export interface WorkflowDeliverable {
  title: string;
  objective: string;
  markdown: string;
  tokens: number;
  sections: number;
}

export interface WorkflowRun {
  id: string;
  templateId: string;
  objective: string;
  steps: WorkflowStepResult[];
  metrics: WorkflowRunMetrics;
  deliverable: WorkflowDeliverable;
  completedAt: string;
}

export class WorkflowValidationError extends Error {
  readonly issues: string[];

  constructor(issues: string[]) {
    super(issues.join(' '));
    this.name = 'WorkflowValidationError';
    this.issues = issues;
  }
}

export const MAX_OBJECTIVE_LENGTH = 12000;
export const MAX_INSTRUCTIONS_LENGTH = 2000;

const MODEL_LABELS: Record<WorkflowModelId, string> = {
  kavora: 'Kavora',
  'kavora-pro': 'Kavora Pro',
  'kavora-light': 'Kavora Light',
};

export function getWorkflowModelLabel(modelId: WorkflowModelId): string {
  return MODEL_LABELS[modelId];
}

/* -------------------------------------------------------------------------- */
/*  Flagship blueprints                                                       */
/* -------------------------------------------------------------------------- */

const STEP_TITLES = {
  deconstruct: 'Deconstruct Requirements & Constraints',
  architecture: 'System Architecture & Edge Cases',
  implementation: 'Production Implementation & Tests',
  audit: 'Security, Performance & Token Audit',
} as const;

function buildSteps(content: Record<StepKind, string>): WorkflowStepBlueprint[] {
  return [
    {
      index: '01',
      title: STEP_TITLES.deconstruct,
      modelId: 'kavora-light',
      kind: 'analysis',
      instructions: content.analysis,
      heading: 'Requirements & Constraints',
      baseLatencyMs: 420,
    },
    {
      index: '02',
      title: STEP_TITLES.architecture,
      modelId: 'kavora-pro',
      kind: 'architecture',
      instructions: content.architecture,
      heading: 'Architecture & Edge Cases',
      baseLatencyMs: 880,
    },
    {
      index: '03',
      title: STEP_TITLES.implementation,
      modelId: 'kavora',
      kind: 'implementation',
      instructions: content.implementation,
      heading: 'Implementation & Tests',
      baseLatencyMs: 1240,
    },
    {
      index: '04',
      title: STEP_TITLES.audit,
      modelId: 'kavora-pro',
      kind: 'audit',
      instructions: content.audit,
      heading: 'Security, Performance & Token Audit',
      baseLatencyMs: 1620,
    },
  ];
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'full-stack-feature-blueprint',
    title: 'Full-Stack Feature Blueprint',
    tagline: 'Requirements to a shippable, reviewed feature in one pass.',
    category: 'Product Engineering',
    objective:
      'Design and deliver a production-ready feature blueprint for a collaborative document review surface with inline comments and presence.',
    steps: buildSteps({
      analysis:
        'Extract the essential requirement set, hard constraints, non-goals, and unresolved assumptions. Rank each assumption by blast radius.',
      architecture:
        'Propose the client, API, and persistence boundaries. Enumerate edge cases for concurrency, stale writes, and failure recovery.',
      implementation:
        'Write the production implementation outline with typed interfaces, error handling, and the test matrix that proves the happy path and failure paths.',
      audit:
        'Audit for authorization gaps, injection surfaces, unbounded payloads, and rendering hot spots. Estimate token and context cost.',
    }),
  },
  {
    id: 'production-code-security-audit',
    title: 'Production Code & Security Audit',
    tagline: 'Threat model, harden, then verify the hardening.',
    category: 'Security',
    objective:
      'Audit a multi-tenant Node service handling webhook ingestion and file uploads for security, denial-of-service, and correctness risk.',
    steps: buildSteps({
      analysis:
        'Inventory the trust boundaries, data classifications, and abuse cases implied by the described system before proposing changes.',
      architecture:
        'Map each trust boundary to a control: authentication, authorization, validation, sandboxing, rate limiting, and audit logging.',
      implementation:
        'Deliver the hardened implementation plan with concrete middleware, schema validation, and regression tests per control.',
      audit:
        'Re-audit the plan for residual risk, cost of enforcement, and measurable verification signals. Rank findings by severity.',
    }),
  },
  {
    id: 'incident-root-cause-analysis',
    title: 'Incident Root-Cause Analysis',
    tagline: 'Timeline, causal chain, and durable prevention.',
    category: 'Reliability',
    objective:
      'Run a root-cause analysis for a checkout latency regression that surfaced only during peak regional traffic and recovered after a deploy rollback.',
    steps: buildSteps({
      analysis:
        'Normalize the incident timeline, separate symptoms from causes, and list the evidence that would confirm or refute each hypothesis.',
      architecture:
        'Model the system path under peak load and identify the causal chain, including the conditions that made the failure intermittent.',
      implementation:
        'Define the corrective changes with owners, sequencing, and the tests or gates that prevent recurrence.',
      audit:
        'Review preventability, alerting coverage, and rollback safety. Convert each finding into an actionable follow-up.',
    }),
  },
  {
    id: 'prd-to-technical-spec',
    title: 'PRD to Technical Spec Synthesis',
    tagline: 'A product brief becomes an engineering contract.',
    category: 'Specification',
    objective:
      'Translate a product brief for a self-serve analytics dashboard into a technical specification with data contracts, interfaces, and launch criteria.',
    steps: buildSteps({
      analysis:
        'Convert the brief into testable requirements, explicit out-of-scope items, and the decisions that must be made before build starts.',
      architecture:
        'Define data contracts, query boundaries, caching strategy, and the edge cases that will appear once real tenant data arrives.',
      implementation:
        'Produce the delivery plan with milestones, typed interfaces, migration notes, and acceptance tests mapped to requirements.',
      audit:
        'Audit the spec for ambiguity, cost exposure, telemetry gaps, and token or context budget. Confirm every requirement has a verification.',
    }),
  },
];

export function getWorkflowTemplate(templateId: string): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((template) => template.id === templateId);
}

/* -------------------------------------------------------------------------- */
/*  Prompt assembly + deterministic synthesis                                 */
/* -------------------------------------------------------------------------- */

export interface StepPromptInput {
  objective: string;
  step: WorkflowStepBlueprint;
  priorResults: readonly WorkflowStepResult[];
}

function truncate(text: string, limit: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  return normalized.length > limit ? `${normalized.slice(0, limit).trimEnd()}…` : normalized;
}

/** Compact digest of the prior chain — keeps prompts bounded and deterministic. */
export function digestPriorResults(priorResults: readonly WorkflowStepResult[]): string {
  return priorResults
    .map(
      (result) =>
        `- [${result.index}] ${result.title} (${getWorkflowModelLabel(result.modelId)}): ${truncate(result.output, 220)}`,
    )
    .join('\n');
}

export function buildStepPrompt({ objective, step, priorResults }: StepPromptInput): string {
  const digest = digestPriorResults(priorResults);
  return [
    `Kavora pipeline step ${step.index} — ${step.title}`,
    `Operator objective: ${truncate(objective, 1200)}`,
    `Step instructions: ${truncate(step.instructions, 1200)}`,
    priorResults.length > 0
      ? `Inherited context:\n${digest}`
      : 'Inherited context: none (first step).',
    'Output contract: structured Markdown with headings, numbered or bulleted findings, and explicit verification.',
  ].join('\n\n');
}

function keywordList(objective: string, limit: number): string[] {
  const stopWords = new Set([
    'the',
    'and',
    'for',
    'with',
    'that',
    'this',
    'from',
    'into',
    'after',
    'before',
    'only',
    'when',
    'their',
    'there',
    'them',
    'then',
    'than',
    'have',
    'will',
    'must',
    'should',
    'which',
    'while',
    'a',
    'an',
    'of',
    'to',
    'in',
    'on',
    'or',
    'is',
    'it',
    'be',
    'as',
    'by',
    'at',
    'we',
    'our',
  ]);
  const seen = new Set<string>();
  const words = objective
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 3 && !stopWords.has(word));
  for (const word of words) {
    if (seen.size >= limit) break;
    seen.add(word);
  }
  return [...seen];
}

function subjectLabel(objective: string): string {
  return truncate(objective.replace(/[.!?]+$/, ''), 96) || 'the stated objective';
}

function priorSignal(priorResults: readonly WorkflowStepResult[], fallback: string): string {
  const latest = priorResults[priorResults.length - 1];
  return latest ? truncate(latest.output.replace(/[#*`>_-]/g, ''), 120) : fallback;
}

function renderStepOutput(
  step: WorkflowStepBlueprint,
  objective: string,
  priorResults: readonly WorkflowStepResult[],
): string {
  const subject = subjectLabel(objective);
  const focus = keywordList(objective, 5);
  const focusLine = focus.length > 0 ? focus.join(', ') : 'scope, constraints, verification';
  const inherited = priorSignal(priorResults, 'No inherited context; establishing the baseline.');

  const sections: Record<StepKind, string[]> = {
    analysis: [
      `### ${step.heading}`,
      '',
      `**Objective under analysis** — ${subject}`,
      '',
      `**Primary focus areas** — ${focusLine}`,
      '',
      '**Requirements**',
      '1. Restate the outcome as a testable statement with an observable success signal.',
      '2. Separate hard constraints (budget, compliance, platform) from preferences.',
      '3. List explicit non-goals so scope cannot drift in later steps.',
      '',
      '**Constraints & assumptions**',
      `- Assumption: ${focus[0] ?? 'the objective'} is the dominant driver of cost and risk.`,
      '- Assumption: existing interfaces stay stable during the first delivery slice.',
      '- Constraint: every claim in this pipeline must be verifiable by a named check.',
      '',
      '**Open questions to resolve before build**',
      '1. Which requirement fails hardest if the deadline compresses?',
      '2. What measurement proves the change worked after release?',
    ],
    architecture: [
      `### ${step.heading}`,
      '',
      `**Inherited context** — ${inherited}`,
      '',
      '**Proposed boundaries**',
      '- Client surface: typed state, optimistic updates, explicit failure states.',
      '- Service layer: validated commands, idempotent handlers, bounded payloads.',
      '- Persistence: versioned contracts, append-only audit trail, reversible migrations.',
      '',
      '**Edge cases**',
      '1. Concurrent writers mutate the same record; last-write-wins loses intent.',
      '2. A retried command replays against an already-applied change.',
      '3. Partial failure leaves dependent records inconsistent.',
      '4. Peak load saturates one boundary while others stay idle.',
      '',
      '**Decision record**',
      '- Prefer a modular boundary first; extract a service only when traces justify it.',
      `- Revisit: ${focus[1] ?? 'the second focus area'} if the measurement contradicts the model.`,
    ],
    implementation: [
      `### ${step.heading}`,
      '',
      `**Inherited context** — ${inherited}`,
      '',
      '**Implementation outline**',
      '1. Define the typed contract (command, result, discriminated error union) before behavior.',
      '2. Implement validation at the trust boundary; never trust client-shaped data.',
      '3. Keep the write path idempotent with an operation key and a short replay window.',
      '4. Emit structured telemetry for every failure branch, not only success.',
      '',
      '**Test matrix**',
      '- Happy path with representative payloads.',
      '- Invalid input rejected with a typed, actionable error.',
      '- Duplicate submission produces exactly one effect.',
      '- Cancellation mid-flight leaves no partial writes.',
      '',
      '**Definition of done**',
      '- Typecheck, lint, and tests pass with zero warnings introduced by the change.',
      `- The ${focus[0] ?? 'primary'} success signal is observed in staging.`,
    ],
    audit: [
      `### ${step.heading}`,
      '',
      `**Inherited context** — ${inherited}`,
      '',
      '**Security review**',
      '- Authorization is enforced server-side per object, not per route.',
      '- Untrusted input is validated against a closed schema with bounded sizes.',
      '- Secrets never enter logs, artifacts, or prompt context.',
      '',
      '**Performance review**',
      '- Hot paths avoid per-request full scans; indexes match query shapes.',
      '- Payloads are paginated with a hard ceiling and a stable sort key.',
      '- Token and context usage stay within the declared step budget.',
      '',
      '**Findings**',
      '1. Residual risk: replay window wider than the retry policy — tighten and test.',
      '2. Residual risk: no alert on sustained error-rate regression — add a tripwire.',
      '3. Verified: rollback path is tested and does not require manual data repair.',
    ],
  };

  return sections[step.kind].join('\n');
}

/* -------------------------------------------------------------------------- */
/*  Validation                                                                */
/* -------------------------------------------------------------------------- */

export interface PipelineValidationInput {
  objective: string;
  steps: readonly Pick<WorkflowStepBlueprint, 'index' | 'instructions'>[];
}

export function validatePipelineInput({ objective, steps }: PipelineValidationInput): string[] {
  const issues: string[] = [];
  if (!objective.trim()) issues.push('An operator objective is required.');
  if (objective.length > MAX_OBJECTIVE_LENGTH) issues.push('The operator objective is too long.');
  if (steps.length === 0) issues.push('A pipeline needs at least one step.');
  steps.forEach((step, position) => {
    if (!step.instructions.trim()) issues.push(`Step ${step.index} needs instructions.`);
    if (step.instructions.length > MAX_INSTRUCTIONS_LENGTH) {
      issues.push(`Step ${step.index} instructions exceed the limit.`);
    }
    if (position > 0 && steps[position - 1]?.index === step.index) {
      issues.push(`Step index ${step.index} is duplicated.`);
    }
  });
  return issues;
}

/* -------------------------------------------------------------------------- */
/*  Deterministic step execution                                              */
/* -------------------------------------------------------------------------- */

function computeStepTelemetry(
  step: WorkflowStepBlueprint,
  prompt: string,
  output: string,
): { promptTokens: number; completionTokens: number; totalTokens: number; durationMs: number } {
  const promptTokens = estimateMarkdownTokens(prompt);
  const completionTokens = estimateMarkdownTokens(output);
  const durationMs = Math.max(1, Math.round(step.baseLatencyMs + completionTokens * 1.6));
  return {
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    durationMs,
  };
}

/** Execute one step against the outputs produced so far. */
export function runWorkflowStep(
  step: WorkflowStepBlueprint,
  objective: string,
  priorResults: readonly WorkflowStepResult[] = [],
): WorkflowStepResult {
  const prompt = buildStepPrompt({ objective, step, priorResults });
  const output = renderStepOutput(step, objective, priorResults);
  const telemetry = computeStepTelemetry(step, prompt, output);
  return {
    index: step.index,
    title: step.title,
    modelId: step.modelId,
    status: 'completed',
    instructions: step.instructions,
    output,
    chainedFrom: priorResults.length,
    ...telemetry,
  };
}

export function aggregateMetrics(
  steps: readonly WorkflowStepResult[],
  elapsedMs = 0,
): WorkflowRunMetrics {
  const promptTokens = steps.reduce((total, step) => total + step.promptTokens, 0);
  const completionTokens = steps.reduce((total, step) => total + step.completionTokens, 0);
  const summedDuration = steps.reduce((total, step) => total + step.durationMs, 0);
  const elapsed = Math.max(0, Math.round(elapsedMs));
  const modelsUsed = steps.reduce<WorkflowModelId[]>((models, step) => {
    if (!models.includes(step.modelId)) models.push(step.modelId);
    return models;
  }, []);
  return {
    stepCount: steps.length,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    totalDurationMs: summedDuration,
    averageDurationMs: steps.length > 0 ? Math.round(summedDuration / steps.length) : 0,
    elapsedMs: elapsed,
    tokensPerSecond: Number((completionTokens / Math.max(summedDuration / 1000, 0.001)).toFixed(1)),
    modelsUsed,
  };
}

export interface AssembleDeliverableInput {
  title: string;
  objective: string;
  steps: readonly WorkflowStepResult[];
  metrics: WorkflowRunMetrics;
}

export function assembleDeliverable({
  title,
  objective,
  steps,
  metrics,
}: AssembleDeliverableInput): WorkflowDeliverable {
  const frontMatter = [
    `# ${title}`,
    '',
    `> **Objective** — ${truncate(objective, 400)}`,
    '',
    `**Pipeline** — ${steps.length} steps · ${metrics.totalTokens} tokens · ${metrics.totalDurationMs} ms · ${metrics.modelsUsed
      .map(getWorkflowModelLabel)
      .join(' → ')}`,
    '',
  ].join('\n');

  const body = steps
    .map((step) =>
      [
        step.output,
        '',
        `_Telemetry — ${getWorkflowModelLabel(step.modelId)} · ${step.totalTokens} tokens · ${step.durationMs} ms · chained from ${step.chainedFrom} prior step(s)._`,
      ].join('\n'),
    )
    .join('\n\n---\n\n');

  const lineage = [
    '',
    '---',
    '',
    '### Pipeline Lineage',
    ...steps.map(
      (step) =>
        `${step.index}. **${step.title}** — ${getWorkflowModelLabel(step.modelId)}, ${step.totalTokens} tokens, ${step.durationMs} ms`,
    ),
  ].join('\n');

  const markdown = `${frontMatter}\n${body}\n${lineage}\n`;
  return {
    title,
    objective,
    markdown,
    tokens: estimateMarkdownTokens(markdown),
    sections: steps.length,
  };
}

export interface ExecuteWorkflowInput {
  template: WorkflowTemplate;
  objective: string;
  steps?: readonly WorkflowStepBlueprint[];
  onStepComplete?: (result: WorkflowStepResult, total: number) => void;
  now?: () => number;
}

/**
 * Run a full pipeline. Steps execute sequentially because each one consumes the
 * outputs of every step before it.
 */
export function executeWorkflow({
  template,
  objective,
  steps,
  onStepComplete,
  now = () => Date.now(),
}: ExecuteWorkflowInput): WorkflowRun {
  const blueprint = steps ?? template.steps;
  const issues = validatePipelineInput({ objective, steps: blueprint });
  if (issues.length > 0) throw new WorkflowValidationError(issues);

  const startedAt = now();
  const results: WorkflowStepResult[] = [];
  for (const step of blueprint) {
    const result = runWorkflowStep(step, objective, results);
    results.push(result);
    onStepComplete?.(result, blueprint.length);
  }
  const trimmedObjective = objective.trim();
  const metrics = aggregateMetrics(results, now() - startedAt);
  return {
    id: `${template.id}-${startedAt}`,
    templateId: template.id,
    objective: trimmedObjective,
    steps: results,
    metrics,
    deliverable: assembleDeliverable({
      title: template.title,
      objective: trimmedObjective,
      steps: results,
      metrics,
    }),
    completedAt: new Date(startedAt).toISOString(),
  };
}

/** Convenience helper for tests and previews: run a template by id. */
export function executeWorkflowById(
  templateId: string,
  objective?: string,
  now?: () => number,
): WorkflowRun {
  const template = getWorkflowTemplate(templateId);
  if (!template) throw new WorkflowValidationError([`Unknown workflow template: ${templateId}`]);
  return executeWorkflow({ template, objective: objective ?? template.objective, now });
}

export interface StepTelemetryBadge {
  latency: string;
  tokens: string;
}

export function formatStepBadge(
  result: Pick<WorkflowStepResult, 'durationMs' | 'totalTokens'>,
): StepTelemetryBadge {
  return {
    latency: `${result.durationMs} ms`,
    tokens: `${result.totalTokens} tok`,
  };
}

export function withUpdatedInstructions(
  steps: readonly WorkflowStepBlueprint[],
  index: string,
  instructions: string,
): WorkflowStepBlueprint[] {
  return steps.map((step) => (step.index === index ? { ...step, instructions } : step));
}

/** Executes the edited blueprint on the server; only missing fetch/relative-URL test runtimes use offline synthesis. */
export async function runServerDagWorkflow(
  template: WorkflowTemplate,
  inputText: string,
): Promise<WorkflowRun> {
  const issues = validatePipelineInput({ objective: inputText, steps: template.steps });
  if (issues.length) throw new WorkflowValidationError(issues);
  if (typeof fetch !== 'function') return executeWorkflow({ template, objective: inputText });
  let response: Response;
  try {
    response = await fetch('/api/workflows/execute', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        perRequestTokens: 32768,
        perPipelineTokens: 262144,
        steps: template.steps.map((step, i) => ({
          id: step.index,
          dependsOn: template.steps.slice(0, i).map((s) => s.index),
          prompt: `${inputText.trim()}\n${step.heading}\n${step.instructions}`,
          maxTokens: 2048,
        })),
      }),
    });
  } catch (error) {
    if (
      error instanceof TypeError &&
      (error.cause as { code?: string } | undefined)?.code === 'ERR_INVALID_URL'
    )
      return executeWorkflow({ template, objective: inputText });
    throw new Error('Server DAG unavailable. Please retry.');
  }
  if (!response.ok) throw new Error(`Server DAG execution failed (${response.status}).`);
  const data = await response.json();
  const results: WorkflowStepResult[] = template.steps.map((step, i) => {
    const result = data.results?.[step.index];
    const span = data.spans?.find((s: { stepId: string }) => s.stepId === step.index);
    if (
      !result ||
      typeof result.output !== 'string' ||
      !span ||
      ![result.promptTokens, result.completionTokens, span.durationMs].every(
        (n) => Number.isFinite(n) && n >= 0,
      )
    )
      throw new Error('Invalid server DAG response.');
    return {
      ...step,
      ...result,
      status: 'completed',
      totalTokens: result.promptTokens + result.completionTokens,
      durationMs: Math.round(span.durationMs * 10) / 10,
      chainedFrom: i,
    };
  });
  const metrics = aggregateMetrics(results, data.durationMs);
  return {
    id: data.traceId,
    templateId: template.id,
    objective: inputText.trim(),
    steps: results,
    metrics,
    deliverable: assembleDeliverable({
      title: template.title,
      objective: inputText.trim(),
      steps: results,
      metrics,
    }),
    completedAt: new Date().toISOString(),
  };
}
