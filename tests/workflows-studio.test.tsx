import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { WorkflowStudio } from '@/features/workflows/WorkflowStudio';
import {
  aggregateMetrics,
  assembleDeliverable,
  buildStepPrompt,
  executeWorkflow,
  executeWorkflowById,
  getWorkflowModelLabel,
  getWorkflowTemplate,
  MAX_OBJECTIVE_LENGTH,
  runWorkflowStep,
  validatePipelineInput,
  WORKFLOW_TEMPLATES,
  WorkflowValidationError,
  withUpdatedInstructions,
} from '@/features/workflows/workflow-engine';

const OBJECTIVE = 'Ship a multi-tenant audit log with tamper-evident retention.';

describe('workflow blueprints', () => {
  it('ships the four flagship pipelines with the canonical step chain', () => {
    expect(WORKFLOW_TEMPLATES).toHaveLength(4);
    expect(WORKFLOW_TEMPLATES.map((template) => template.title)).toEqual([
      'Full-Stack Feature Blueprint',
      'Production Code & Security Audit',
      'Incident Root-Cause Analysis',
      'PRD to Technical Spec Synthesis',
    ]);

    for (const template of WORKFLOW_TEMPLATES) {
      expect(template.steps.map((step) => step.index)).toEqual(['01', '02', '03', '04']);
      expect(template.steps.map((step) => step.modelId)).toEqual([
        'kavora-light',
        'kavora-pro',
        'kavora',
        'kavora-pro',
      ]);
      expect(template.steps[0]?.title).toBe('Deconstruct Requirements & Constraints');
      expect(template.steps[1]?.title).toBe('System Architecture & Edge Cases');
      expect(template.steps[2]?.title).toBe('Production Implementation & Tests');
      expect(template.steps[3]?.title).toBe('Security, Performance & Token Audit');
      expect(template.steps.every((step) => step.instructions.length > 0)).toBe(true);
    }
  });

  it('resolves templates by id and labels every model', () => {
    expect(getWorkflowTemplate('incident-root-cause-analysis')?.title).toBe(
      'Incident Root-Cause Analysis',
    );
    expect(getWorkflowTemplate('does-not-exist')).toBeUndefined();
    expect(getWorkflowModelLabel('kavora-pro')).toBe('Kavora Pro');
    expect(getWorkflowModelLabel('kavora-light')).toBe('Kavora Light');
  });

  it('validates objectives and step instructions', () => {
    const template = getWorkflowTemplate('prd-to-technical-spec')!;
    expect(validatePipelineInput({ objective: OBJECTIVE, steps: template.steps })).toEqual([]);
    expect(validatePipelineInput({ objective: '   ', steps: template.steps })[0]).toMatch(
      /objective/i,
    );
    expect(
      validatePipelineInput({
        objective: 'x'.repeat(MAX_OBJECTIVE_LENGTH + 1),
        steps: template.steps,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      validatePipelineInput({
        objective: OBJECTIVE,
        steps: [template.steps[0]!, { ...template.steps[1]!, instructions: '  ' }],
      })[0],
    ).toMatch(/instructions/i);
  });
});

describe('multi-step pipeline execution', () => {
  it('runs every step sequentially and chains prior outputs into later prompts', () => {
    const template = getWorkflowTemplate('full-stack-feature-blueprint')!;
    const order: string[] = [];
    const run = executeWorkflow({
      template,
      objective: OBJECTIVE,
      now: () => 1_000,
      onStepComplete: (result, total) => {
        order.push(result.index);
        expect(total).toBe(template.steps.length);
      },
    });

    expect(order).toEqual(['01', '02', '03', '04']);
    expect(run.steps).toHaveLength(4);
    expect(run.steps.every((step) => step.status === 'completed')).toBe(true);
    expect(run.objective).toBe(OBJECTIVE);

    // First step has no inherited context; each later step inherits all before it.
    expect(run.steps[0]?.chainedFrom).toBe(0);
    expect(run.steps.map((step) => step.chainedFrom)).toEqual([0, 1, 2, 3]);

    const thirdPrompt = buildStepPrompt({
      objective: OBJECTIVE,
      step: template.steps[2]!,
      priorResults: run.steps.slice(0, 2),
    });
    expect(thirdPrompt).toContain('Inherited context');
    expect(thirdPrompt).toContain(run.steps[0]!.title);
    expect(thirdPrompt).toContain(run.steps[1]!.title);

    // The opening step states it starts from a clean baseline; the next one
    // carries the first step's findings forward.
    expect(run.steps[0]?.output).not.toContain('Inherited context');
    expect(run.steps[1]?.output).toContain('Inherited context');
    expect(run.steps[1]?.output).toContain('Requirements & Constraints');
  });

  it('produces deterministic output for identical inputs', () => {
    const first = executeWorkflowById('production-code-security-audit', OBJECTIVE, () => 42);
    const second = executeWorkflowById('production-code-security-audit', OBJECTIVE, () => 42);
    expect(second.steps.map((step) => step.output)).toEqual(first.steps.map((step) => step.output));
    expect(second.metrics.totalTokens).toBe(first.metrics.totalTokens);
  });

  it('tracks per-step token usage and duration', () => {
    const template = getWorkflowTemplate('incident-root-cause-analysis')!;
    const result = runWorkflowStep(template.steps[3]!, OBJECTIVE, []);

    expect(result.promptTokens).toBeGreaterThan(0);
    expect(result.completionTokens).toBeGreaterThan(0);
    expect(result.totalTokens).toBe(result.promptTokens + result.completionTokens);
    expect(result.durationMs).toBeGreaterThan(template.steps[3]!.baseLatencyMs);
    expect(result.output).toContain('Security review');
  });

  it('aggregates tokens, latency, throughput, and model coverage', () => {
    const run = executeWorkflowById('prd-to-technical-spec', OBJECTIVE, () => 500);
    const { metrics, steps } = run;

    expect(metrics.stepCount).toBe(4);
    expect(metrics.promptTokens).toBe(steps.reduce((total, step) => total + step.promptTokens, 0));
    expect(metrics.completionTokens).toBe(
      steps.reduce((total, step) => total + step.completionTokens, 0),
    );
    expect(metrics.totalTokens).toBe(metrics.promptTokens + metrics.completionTokens);
    expect(metrics.totalDurationMs).toBe(steps.reduce((total, step) => total + step.durationMs, 0));
    expect(metrics.averageDurationMs).toBeGreaterThan(0);
    expect(metrics.averageDurationMs * metrics.stepCount).toBeGreaterThanOrEqual(
      metrics.totalDurationMs,
    );
    expect(metrics.tokensPerSecond).toBeGreaterThan(0);
    expect(metrics.elapsedMs).toBe(0);
    expect(metrics.modelsUsed).toEqual(['kavora-light', 'kavora-pro', 'kavora']);

    const manual = aggregateMetrics(steps, 5_000);
    expect(manual.totalTokens).toBe(metrics.totalTokens);
    expect(manual.averageDurationMs).toBe(metrics.averageDurationMs);
    expect(manual.totalDurationMs).toBe(metrics.totalDurationMs);
    expect(manual.elapsedMs).toBe(5_000);
    expect(manual.tokensPerSecond).toBe(metrics.tokensPerSecond);
  });

  it('assembles one unified deliverable from every step section', () => {
    const run = executeWorkflowById('full-stack-feature-blueprint', OBJECTIVE, () => 2_048);
    const { deliverable, steps } = run;

    expect(deliverable.sections).toBe(steps.length);
    expect(deliverable.tokens).toBeGreaterThan(0);
    expect(deliverable.markdown).toContain(
      `# ${run.templateId === 'full-stack-feature-blueprint' ? 'Full-Stack Feature Blueprint' : ''}`,
    );
    expect(deliverable.markdown).toContain('Pipeline Lineage');
    for (const step of steps) {
      expect(deliverable.markdown).toContain(step.title);
    }

    const rebuilt = assembleDeliverable({
      title: 'Full-Stack Feature Blueprint',
      objective: OBJECTIVE,
      steps,
      metrics: run.metrics,
    });
    expect(rebuilt.markdown).toBe(deliverable.markdown);
  });

  it('rejects invalid pipelines and unknown templates', () => {
    const template = getWorkflowTemplate('full-stack-feature-blueprint')!;
    expect(() => executeWorkflow({ template, objective: '   ' })).toThrow(WorkflowValidationError);
    expect(() => executeWorkflowById('unknown-template')).toThrow(/Unknown workflow template/);
  });

  it('applies edited step instructions to the next run', () => {
    const template = getWorkflowTemplate('full-stack-feature-blueprint')!;
    const edited = withUpdatedInstructions(
      template.steps,
      '02',
      'Focus only on offline conflict resolution.',
    );
    expect(edited[1]?.instructions).toBe('Focus only on offline conflict resolution.');
    expect(edited[0]?.instructions).toBe(template.steps[0]?.instructions);

    const run = executeWorkflow({ template, objective: OBJECTIVE, steps: edited, now: () => 7 });
    expect(run.steps[1]?.instructions).toBe('Focus only on offline conflict resolution.');
  });
});

describe('WorkflowStudio', () => {
  beforeEach(() => {
    localStorage.clear();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  it('renders the studio header, navigation, templates, and step chain', () => {
    render(<WorkflowStudio />);

    expect(
      screen.getByRole('heading', { name: 'Kavora Pipelines · Multi-Step Agent Workflows' }),
    ).toBeInTheDocument();

    for (const label of ['Workspace', 'Arena', 'Prompts', 'Memory', 'Analytics', 'Artifacts']) {
      expect(screen.getByRole('link', { name: label })).toBeInTheDocument();
    }

    const templates = screen.getByLabelText('Workflow templates');
    expect(within(templates).getAllByRole('button')).toHaveLength(4);
    expect(
      within(templates).getByRole('button', { name: /Full-Stack Feature Blueprint/ }),
    ).toHaveAttribute('aria-pressed', 'true');

    const chain = screen.getByLabelText('Pipeline steps');
    for (const index of ['01', '02', '03', '04']) {
      expect(within(chain).getByText(`Step ${index}`)).toBeInTheDocument();
    }
    expect(within(chain).getAllByText('Idle')).toHaveLength(4);
    expect(within(chain).getByText('Kavora Light')).toBeInTheDocument();
    expect(within(chain).getAllByText('Kavora Pro')).toHaveLength(2);
  });

  it('runs a pipeline and surfaces step output plus the unified deliverable', async () => {
    render(<WorkflowStudio />);

    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/ }));

    await waitFor(
      () => {
        expect(screen.getAllByText('Completed')).toHaveLength(4);
      },
      { timeout: 8_000 },
    );

    expect(screen.getByRole('heading', { name: 'Final Deliverable' })).toBeInTheDocument();
    expect(screen.getByText(/Pipeline Lineage/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy Markdown/ })).toBeEnabled();
    expect(screen.getByRole('button', { name: /Send to Main Workspace/ })).toBeEnabled();
    expect(screen.getByText('4/4 steps complete')).toBeInTheDocument();
  });

  it('copies the deliverable markdown and hands it to the main workspace', async () => {
    render(<WorkflowStudio />);

    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/ }));
    await waitFor(() => expect(screen.getAllByText('Completed')).toHaveLength(4), {
      timeout: 8_000,
    });

    fireEvent.click(screen.getByRole('button', { name: /Copy Markdown/ }));
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled());
    const copied = vi.mocked(navigator.clipboard.writeText).mock.calls[0]?.[0] as string;
    expect(copied).toContain('Pipeline Lineage');
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Send to Main Workspace/ }));
    const stored = localStorage.getItem('kavora:pipelines:handoff');
    expect(stored).toBeTruthy();
    expect(JSON.parse(stored as string)).toMatchObject({
      source: 'pipelines',
      sections: 4,
      title: 'Full-Stack Feature Blueprint',
    });
    expect(
      await screen.findByText('Deliverable queued for the main workspace.'),
    ).toBeInTheDocument();
  });

  it('switches templates and guards against an empty objective', async () => {
    render(<WorkflowStudio />);

    const templates = screen.getByLabelText('Workflow templates');
    fireEvent.click(
      within(templates).getByRole('button', { name: /Incident Root-Cause Analysis/ }),
    );
    expect(
      screen.getByRole('heading', { name: 'Incident Root-Cause Analysis' }),
    ).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Operator objective'), { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/ }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/objective/i);
  });

  it('inspects a completed step output from the chain', async () => {
    render(<WorkflowStudio />);

    fireEvent.click(screen.getByRole('button', { name: /Run Pipeline/ }));
    await waitFor(() => expect(screen.getAllByText('Completed')).toHaveLength(4), {
      timeout: 8_000,
    });

    const chain = screen.getByLabelText('Pipeline steps');
    const stepButton = within(chain)
      .getAllByRole('button')
      .find((button) => button.textContent?.includes('System Architecture & Edge Cases'));
    expect(stepButton).toBeDefined();
    fireEvent.click(stepButton as HTMLElement);

    expect(screen.getByRole('heading', { name: 'Step 02 output' })).toBeInTheDocument();
    expect(screen.getByText(/Proposed boundaries/)).toBeInTheDocument();
  });
});
