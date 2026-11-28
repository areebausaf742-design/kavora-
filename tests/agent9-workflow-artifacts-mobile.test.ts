import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { WorkbenchPanel } from '@/components/chat/WorkbenchPanel';
import { WorkflowStudio } from '@/features/workflows/WorkflowStudio';
import { ArtifactGallery } from '@/features/artifacts/ArtifactGallery';
import { POST as executeWorkflow } from '@/app/api/workflows/execute/route';
import { POST as workflow } from '@/app/api/workflow/route';
import { resetWorkflowGuards } from '@/app/api/workflows/execute/route';
import { POST as tools, resetToolsGuards } from '@/app/api/tools/route';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

function request(path: string, body: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.19' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  resetRateLimitStore();
  resetWorkflowGuards();
  resetToolsGuards();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
});

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('workflow and tool endpoints', () => {
  it('executes local workflow steps with timing spans and no-store', async () => {
    const response = await executeWorkflow(request('/api/workflows/execute', {
      perRequestTokens: 1000, perPipelineTokens: 8000,
      steps: [
        { id: 'first', dependsOn: [], provider: 'local', prompt: 'Explain a flow', maxTokens: 10 },
        { id: 'second', dependsOn: ['first'], provider: 'local', prompt: 'Explain next', maxTokens: 10 },
      ],
    }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body.spans[0]).toMatchObject({ stepId: 'first', status: 'ok', durationMs: expect.any(Number) });
    expect(body.durationMs).toBeLessThan(5000);
    expect(body.graph).toEqual({ nodes: [{ id: 'first', provider: 'local' }, { id: 'second', provider: 'local' }], edges: [{ source: 'first', target: 'second' }] });
  });

  it('executes deterministic tools with timing and no-store', async () => {
    const response = await tools(request('/api/tools', { tool: 'calculate_and_verify', input: { expression: '2+2' } }));
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const body = await response.json();
    expect(body).toMatchObject({ ok: true, executionTimeMs: expect.any(Number) });
    expect(body.executionTimeMs).toBeLessThan(5000);
  });

  it('does not cache validation and oversized errors', async () => {
    for (const handler of [workflow, executeWorkflow, tools]) {
      const invalid = await handler(request('/api/test', {}));
      expect(invalid.status).toBe(400);
      expect(invalid.headers.get('cache-control')).toBe('no-store');
      const large = await handler(new Request('http://localhost/api/test', {
        method: 'POST', headers: { 'content-length': '128001' }, body: '{}',
      }));
      expect(large.status).toBe(413);
      expect(large.headers.get('cache-control')).toBe('no-store');
    }
  });
});

describe('artifact gallery mobile layout', () => {
  it('uses a scrollable full-width bottom sheet with an accessible close target', () => {
    const source = readFileSync('src/features/artifacts/ArtifactGallery.tsx', 'utf8');
    expect(source).toContain('max-w-full');
    expect(source).toContain('bottom-0');
    expect(source).toContain('overflow-x-auto');
    expect(source).toContain('min-h-[44px]');
    expect(source).toContain('Close revision dialog');
  });
});


describe('mobile panel rendering', () => {
  beforeEach(() => {
    vi.stubGlobal('innerWidth', 375);
    window.matchMedia = vi.fn().mockImplementation(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
  });

  it('opens a full-width artifact dialog with a touch-sized close button', () => {
    const close = vi.fn();
    render(createElement(WorkbenchPanel, { artifact: { id: 'a', title: 'Example', language: 'ts', code: 'x'.repeat(500) }, onClose: close }));
    const dialog = screen.getByRole('dialog', { name: 'Artifact Panel' });
    expect(dialog).toHaveClass('artifact-dialog', 'w-full', 'max-w-full');
    expect(screen.getByRole('complementary', { name: 'Artifact Panel' }).querySelector('.workbench-content')).toHaveClass('overflow-x-auto');
    const button = screen.getByRole('button', { name: 'Close Artifact Panel' });
    expect(button).toHaveClass('min-h-11');
    fireEvent.click(button);
    expect(close).toHaveBeenCalledOnce();
  });

  it('stacks the workflow inspector and keeps its actions and output usable', () => {
    render(createElement(WorkflowStudio));
    const inspector = screen.getByRole('region', { name: 'Step output inspector' });
    expect(inspector.parentElement).toHaveClass('grid-cols-1');
    expect(inspector.querySelector('.overflow-x-auto')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Run Pipeline' })).toHaveClass('min-h-[44px]');
    expect(screen.getByRole('tab', { name: 'Deliverable' })).toHaveClass('min-h-[44px]');
  });

  it('opens and closes the mobile revision sheet', () => {
    render(createElement(ArtifactGallery));
    fireEvent.click(screen.getByRole('button', { name: 'Create New Artifact Revision' }));
    const button = screen.getByRole('button', { name: 'Close revision dialog' });
    expect(button).toHaveClass('min-h-[44px]');
    const sheet = screen.getByRole('dialog');
    expect(sheet).toHaveClass('w-full', 'max-w-full', 'overflow-y-auto');
    fireEvent.click(button);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
