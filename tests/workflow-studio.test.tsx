import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorkflowStudio } from '@/features/workflows/WorkflowStudio';

describe('WorkflowStudio', () => {
  it('renders pipeline controls using the control-target design token', () => {
    render(<WorkflowStudio />);

    expect(
      screen.getByRole('heading', { name: 'Kavora Pipelines · Multi-Step Agent Workflows' }),
    ).toBeInTheDocument();

    const runButton = screen.getByRole('button', { name: /Run Pipeline/ });
    expect(runButton).toBeInTheDocument();
    expect(runButton.className).toContain('min-h-[var(--control-target)]');
    expect(runButton.className).not.toContain('min-h-[44px]');

    const stepTab = screen.getByRole('tab', { name: 'Step output' });
    const deliverableTab = screen.getByRole('tab', { name: 'Deliverable' });
    expect(stepTab.className).toContain('min-h-[var(--control-target)]');
    expect(deliverableTab.className).toContain('min-h-[var(--control-target)]');
  });

  it('enforces zero raw dimensional literals and zero decorative palettes across compare, verify, and workflows', () => {
    const ownedFiles = [
      'src/features/compare/CompareStudio.tsx',
      'src/features/compare/VerifyResultCard.tsx',
      'src/features/workflows/WorkflowStudio.tsx',
    ];

    for (const relPath of ownedFiles) {
      const source = readFileSync(join(process.cwd(), relPath), 'utf8');
      expect(source, `${relPath} must not contain min-h-[44px]`).not.toContain('min-h-[44px]');
      expect(source, `${relPath} must not contain text-[0.6875rem]`).not.toContain('text-[0.6875rem]');
      expect(source, `${relPath} must not contain raw dimensional literals`).not.toMatch(
        /\b\d+(?:\.\d+)?(?:px|rem|em|ms)\b/i,
      );
      expect(source, `${relPath} must not use decorative non-semantic palettes`).not.toMatch(
        /\b(?:indigo|violet|blue|cyan)-\d+\b/i,
      );
    }

    const workflowSource = readFileSync(
      join(process.cwd(), 'src/features/workflows/WorkflowStudio.tsx'),
      'utf8',
    );
    expect(workflowSource).toContain('min-h-[var(--control-target)]');
  });
});
