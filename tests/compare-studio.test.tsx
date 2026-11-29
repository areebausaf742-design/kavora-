import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/compare/route';
import { CompareStudio } from '@/features/compare/CompareStudio';
import { VerifyResultCard } from '@/features/compare/VerifyResultCard';
import { BENCHMARK_SCENARIOS, evaluateResponse } from '@/features/compare/compare-engine';

describe('comparison evaluation', () => {
  it('returns bounded, structured quality scores', () => {
    const scorecard = evaluateResponse('## Decision\n\nChoose the safer path because it is easier to test.\n\n- Measure the result.');
    expect(scorecard.clarityScore).toBeGreaterThan(0);
    expect(scorecard.clarityScore).toBeLessThanOrEqual(100);
    expect(scorecard.depthScore).toBeGreaterThan(0);
    expect(scorecard.concisenessScore).toBeGreaterThan(0);
    expect(BENCHMARK_SCENARIOS).toHaveLength(3);
    expect(BENCHMARK_SCENARIOS[0]?.results).toHaveLength(3);
  });
});

describe('POST /api/compare', () => {
  it('returns results and aggregate telemetry for valid input', async () => {
    const request = new Request('http://localhost/api/compare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'Explain a practical testing strategy.', models: ['kavora', 'kavora-pro'] }),
    });
    const response = await POST(request);
    const payload = await response.json() as {
      results: Array<{ modelId: string; response: string; reasoningSteps: string[]; scorecard: { clarityScore: number }; latencyMs: number; promptTokens: number; completionTokens: number; tokensPerSecond: number }>;
      metrics: { modelsCompared: number; totalTokens: number; totalLatencyMs: number };
    };

    expect(response.status).toBe(200);
    expect(payload.results).toHaveLength(2);
    expect(payload.results[0]).toMatchObject({ modelId: 'kavora' });
    expect(payload.results[0]?.response.length).toBeGreaterThan(0);
    expect(payload.results[0]?.reasoningSteps.length).toBeGreaterThan(0);
    expect(payload.results[0]?.scorecard.clarityScore).toBeGreaterThan(0);
    expect(payload.results[0]?.latencyMs).toBeGreaterThanOrEqual(0);
    expect(payload.results[0]?.promptTokens).toBeGreaterThan(0);
    expect(payload.results[0]?.completionTokens).toBeGreaterThan(0);
    expect(payload.results[0]?.tokensPerSecond).toBeGreaterThan(0);
    expect(payload.metrics.modelsCompared).toBe(2);
    expect(payload.metrics.totalTokens).toBeGreaterThan(0);
    expect(payload.metrics.totalLatencyMs).toBeGreaterThanOrEqual(0);
  });

  it('returns a 400 for invalid input', async () => {
    const request = new Request('http://localhost/api/compare', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: '   ', models: ['kavora'] }),
    });
    const response = await POST(request);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: 'Invalid comparison request.' });
  });
});

describe('CompareStudio', () => {
  it('renders a benchmark and runs a custom comparison', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        results: [
          {
            modelId: 'kavora',
            response: 'A measured response for your custom prompt.',
            reasoningSteps: ['Clarify the goal.', 'Compare the options.'],
            latencyMs: 510,
            promptTokens: 12,
            completionTokens: 11,
            tokensPerSecond: 21.6,
            scorecard: { clarityScore: 84, depthScore: 78, concisenessScore: 91 },
          },
          {
            modelId: 'kavora-pro',
            response: 'A deeper measured response for your custom prompt.',
            reasoningSteps: ['Clarify the goal.', 'Compare the options.', 'Check the edge cases.'],
            latencyMs: 920,
            promptTokens: 12,
            completionTokens: 14,
            tokensPerSecond: 15.2,
            scorecard: { clarityScore: 88, depthScore: 92, concisenessScore: 82 },
          },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<CompareStudio />);
    expect(screen.getByRole('heading', { name: 'Kavora Arena · Multi-Model Evaluation' })).toBeInTheDocument();
    expect(screen.getByText('Test prompt')).toBeInTheDocument();
    expect(screen.getAllByText(/## Recommendation/)).toHaveLength(2);

    const input = screen.getByPlaceholderText(/Ask a question/);
    fireEvent.change(input, { target: { value: 'Compare caching strategies.' } });
    fireEvent.click(screen.getByRole('button', { name: /Run comparison/ }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/compare', expect.objectContaining({ method: 'POST' })));
    expect(await screen.findByText('A measured response for your custom prompt.')).toBeInTheDocument();
    expect(screen.getByText('A deeper measured response for your custom prompt.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Use this answer' })[0]!);
    expect(screen.getByRole('button', { name: 'Selected' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByText('Picked winner')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});

describe('VerifyResultCard', () => {
  it('renders evidence hierarchy using warm-monochrome tokens', () => {
    render(
      <VerifyResultCard
        result={{
          valid: true,
          provider: 'openai',
          mode: 'live-cloud',
          message: 'API key responded with HTTP 200.',
          latencyMs: 180,
        }}
      />,
    );

    const card = screen.getByTestId('verify-result');
    expect(card).toHaveAttribute('data-valid', 'true');
    expect(screen.getByText('Claim')).toBeInTheDocument();
    expect(screen.getByText('openai')).toBeInTheDocument();
    expect(screen.getByText('Verdict')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText('Evidence')).toBeInTheDocument();
    expect(screen.getByText('API key responded with HTTP 200.')).toBeInTheDocument();
    expect(screen.getByText('Source')).toBeInTheDocument();
    expect(screen.getByText('Live cloud')).toBeInTheDocument();
    expect(screen.getByText('Confidence')).toBeInTheDocument();
    expect(screen.getByText('High')).toBeInTheDocument();
  });
});

describe('compare & workflow design-token hygiene', () => {
  it('contains zero raw min-h-[44px] or text-[0.6875rem] dimensional literals', () => {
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
    }
  });
});
