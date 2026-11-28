import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/compare/route';
import { CompareStudio } from '@/features/compare/CompareStudio';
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
    expect(screen.getAllByText(/## Recommendation/)).toHaveLength(2);

    const input = screen.getByPlaceholderText(/Ask a question/);
    fireEvent.change(input, { target: { value: 'Compare caching strategies.' } });
    fireEvent.click(screen.getByRole('button', { name: /Run comparison/ }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/compare', expect.objectContaining({ method: 'POST' })));
    expect(await screen.findByText('A measured response for your custom prompt.')).toBeInTheDocument();
    expect(screen.getByText('A deeper measured response for your custom prompt.')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: 'Pick winner' })[0]!);
    expect(screen.getByText('Picked winner')).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});
