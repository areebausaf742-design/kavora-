import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsDashboard } from '@/features/analytics/AnalyticsDashboard';
import { buildTelemetryReport, workspaceSamples } from '@/lib/telemetry-analytics';
import { DEFAULT_SETTINGS, STORAGE_KEY } from '@/lib/workspace-storage';
import type { Message, Thread, WorkspaceSnapshot } from '@/types/workspace';

const NOW = Date.UTC(2026, 10, 28, 12);
const DAY = 86_400_000;
const thread = (id: string, modelId: string, time = NOW, title = id): Thread => ({
  id,
  modelId,
  title,
  updatedAt: new Date(time).toISOString(),
  group: 'Today',
});
const user = (content: string): Message => ({ id: 'prompt', role: 'user', content });
const answer = (id: string, content: string): Message => ({ id, role: 'assistant', content });

const sample = {
  threads: [
    thread('a', 'pro'),
    thread('b', 'kavora-pro'),
    thread('c', 'light'),
    thread('empty', 'kavora'),
  ],
  conversations: {
    a: [
      user('plan'),
      {
        ...answer('one', 'abcdefgh'),
        thoughts: ['go', 'now', '  '],
        artifact: { id: 'code', title: 'answer', language: 'text', code: 'return;' },
        telemetry: { firstTokenMs: 100, generationMs: 1000, reasoningCorrect: true },
      },
      {
        ...answer('two', 'four'),
        telemetry: { firstTokenMs: 400, generationMs: 500, reasoningCorrect: false },
      },
    ],
    b: [
      user('abcdefgh'),
      {
        ...answer('three', 'four'),
        thoughts: ['step'],
        telemetry: { firstTokenMs: 200, generationMs: 500, reasoningCorrect: true },
      },
    ],
    c: [user('hi'), { ...answer('four', 'four'), telemetry: { firstTokenMs: 0, generationMs: 0 } }],
    empty: [],
  },
};

describe('workspace telemetry', () => {
  it('accounts for prompt framing, completion text, visible steps and artifact tokens once', () => {
    const report = buildTelemetryReport(workspaceSamples(sample), '24h', NOW);
    expect(report.source).toBe('workspace');
    expect(report.totals).toMatchObject({
      promptTokens: 16,
      completionTokens: 34,
      totalTokens: 50,
      activeThreadCount: 3,
      artifactCount: 1,
      replyCount: 4,
      reasoningSteps: 3,
      reasoningDepthIndex: 0.75,
      reasoningUtilizationPct: 50,
    });
    expect(report.totals.contextEfficiencyPct).toBeCloseTo((50 / (3 * 128_000)) * 100, 8);
    expect(report.threads[0]).toMatchObject({
      promptTokens: 5,
      completionTokens: 23,
      totalTokens: 28,
      artifactCount: 1,
    });
    expect(report.series.at(-1)).toMatchObject({ promptTokens: 16, completionTokens: 34 });
  });

  it('pools reply-level latencies, weights throughput by decode time and grades only assessed replies', () => {
    const { totals, models } = buildTelemetryReport(workspaceSamples(sample), 'live', NOW);
    expect(totals.medianFirstTokenMs).toBe(150);
    const [base, pro, light] = models;
    expect(pro).toMatchObject({
      modelId: 'kavora-pro',
      replyCount: 3,
      medianFirstTokenMs: 200,
      tokensPerSecond: 14.5,
      gradedReplies: 3,
    });
    expect(pro.reasoningAccuracyPct).toBeCloseTo(200 / 3);
    expect(light).toMatchObject({
      modelId: 'kavora-light',
      medianFirstTokenMs: 0,
      tokensPerSecond: null,
      reasoningAccuracyPct: null,
    });
    expect(base).toMatchObject({ modelId: 'kavora', replyCount: 0, medianFirstTokenMs: null });
  });

  it('does not count missing or invalid observations as zero, or mistake request latency for first-token latency', () => {
    const sessions = workspaceSamples({
      threads: [thread('a', 'kavora')],
      conversations: {
        a: [
          {
            ...answer('one', 'Test'),
            thoughts: ['Visible step'],
            telemetry: { firstTokenMs: -1, generationMs: Infinity },
          },
          Object.assign(answer('two', 'Notes'), { usage: { latencyMs: 670 } }),
        ],
      },
    });
    expect(buildTelemetryReport(sessions, 'live', NOW).totals).toMatchObject({
      timedFirstTokens: 0,
      medianFirstTokenMs: null,
      tokensPerSecond: null,
      reasoningAccuracyPct: null,
      reasoningUtilizationPct: 50,
    });
  });

  it('uses inclusive rolling windows, keeps undated threads in Live and never fills a quiet workspace range with benchmarks', () => {
    const threads = [
      thread('edge', 'pro', NOW - DAY),
      thread('week', 'light', NOW - DAY - 1),
      thread('month', 'kavora', NOW - 8 * DAY),
      thread('future', 'pro', NOW + 1),
      { ...thread('undated', 'light'), updatedAt: '' },
    ];
    const samples = workspaceSamples({ threads, conversations: {} });
    const ids = (range: '24h' | '7d' | '30d' | 'live') =>
      buildTelemetryReport(samples, range, NOW).threads.map((r) => r.id);
    expect(ids('24h')).toEqual(['edge']);
    expect(ids('7d')).toEqual(['edge', 'week']);
    expect(ids('30d')).toEqual(['edge', 'week', 'month']);
    expect(ids('live')).toEqual(['edge', 'week', 'month', 'future', 'undated']);
    expect(buildTelemetryReport(samples, '30d', NOW + DAY * 40)).toMatchObject({
      source: 'workspace',
      threads: [],
      totals: { totalTokens: 0 },
    });
  });

  it('derives each benchmark range from the same reproducible corpus and leaves an empty live workspace empty', () => {
    const reports = (['24h', '7d', '30d'] as const).map((range) =>
      buildTelemetryReport([], range, NOW),
    );
    const [day, week, month] = reports;
    expect(day).toEqual(buildTelemetryReport([], '24h', NOW));
    expect(day.totals.totalTokens).toBeLessThan(week.totals.totalTokens);
    expect(week.totals.totalTokens).toBeLessThan(month.totals.totalTokens);
    for (const r of reports) {
      expect(r.source).toBe('benchmark');
      expect(r.series.reduce((n, b) => n + b.promptTokens + b.completionTokens, 0)).toBe(
        r.totals.totalTokens,
      );
      for (const m of r.models) {
        expect(m.medianFirstTokenMs).toBeGreaterThan(0);
        expect(m.tokensPerSecond).toBeGreaterThan(0);
        expect(m.reasoningAccuracyPct).toBeGreaterThan(0);
      }
    }
    expect(buildTelemetryReport([], 'live', NOW)).toMatchObject({
      source: 'workspace',
      threads: [],
      totals: { medianFirstTokenMs: null, totalTokens: 0 },
    });
  });
});

function savedWorkspace(): WorkspaceSnapshot {
  const now = Date.now();
  return {
    version: 1,
    activeId: 'small',
    modelId: 'pro',
    settings: { ...DEFAULT_SETTINGS },
    threads: [
      thread('small', 'light', now - 1000, 'Copy edit'),
      thread('large', 'pro', now - 2 * DAY, 'Architecture review'),
    ],
    conversations: {
      small: [user('Edit')],
      large: [user('Private prompt for the architecture review.'), answer('r', 'Private answer.')],
    },
  };
}
const ledger = () => within(screen.getByRole('table', { name: 'Session Token Breakdown' }));
const pick = (range: string) => fireEvent.click(screen.getByRole('button', { name: range }));

afterEach(() => {
  localStorage.removeItem(STORAGE_KEY);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AnalyticsDashboard', () => {
  it('opens a labeled benchmark, offers every destination and never seeds an empty Live Workspace', async () => {
    render(<AnalyticsDashboard />);
    expect(
      screen.getByRole('heading', { name: 'Kavora Observatory · Performance & Token Telemetry' }),
    ).toBeInTheDocument();
    await screen.findByText('Synthetic benchmark series');
    for (const [name, href] of [
      ['Workspace', '/'],
      ['Arena', '/compare'],
      ['Prompts', '/prompts'],
      ['Memory', '/memory'],
      ['Workflows', '/workflows'],
      ['Artifacts', '/artifacts'],
    ]) {
      expect(screen.getByRole('link', { name })).toHaveAttribute('href', href);
    }
    expect(
      within(screen.getByRole('region', { name: 'Key performance indicators' })).getAllByRole(
        'article',
      ),
    ).toHaveLength(4);
    expect(
      within(screen.getByRole('table', { name: 'Model Efficiency Matrix' })).getAllByRole(
        'rowheader',
      ),
    ).toHaveLength(3);
    pick('30d');
    expect(screen.getByRole('button', { name: '30d' })).toHaveAttribute('aria-pressed', 'true');
    pick('Show all threads');
    expect(
      ledger().getByRole('rowheader', { name: 'Context budget planning' }),
    ).toBeInTheDocument();
    pick('Live Workspace');
    expect(screen.getByText('No saved threads yet.')).toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it('scopes KPIs and rows to thread update time, then searches and sorts just the ledger', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(savedWorkspace()));
    render(<AnalyticsDashboard />);
    await screen.findByText('Workspace snapshot');
    const tokens = screen.getByRole('article', { name: 'Total Context Tokens' });
    expect(
      ledger()
        .getAllByRole('rowheader')
        .map((r) => r.textContent),
    ).toEqual(['Architecture review', 'Copy edit']);
    const initial = tokens.textContent;
    fireEvent.change(screen.getByLabelText('Sort sessions'), {
      target: { value: 'Fewest tokens' },
    });
    expect(ledger().getAllByRole('rowheader')[0]).toHaveTextContent('Copy edit');
    const search = screen.getByRole('searchbox', { name: 'Search sessions' });
    fireEvent.change(search, { target: { value: ' KAVORA PRO ' } });
    expect(ledger().getAllByRole('rowheader')).toHaveLength(1);
    expect(ledger().getByRole('rowheader')).toHaveTextContent('Architecture review');
    expect(tokens.textContent).toBe(initial);
    fireEvent.change(search, { target: { value: 'absent title' } });
    expect(screen.getByText('No sessions match your search.')).toBeInTheDocument();
    pick('Clear search');
    pick('24h');
    expect(ledger().getAllByRole('rowheader')).toHaveLength(1);
    expect(ledger().getByRole('rowheader')).toHaveTextContent('Copy edit');
    expect(tokens.textContent).not.toBe(initial);
  });

  it('recovers from invalid storage and follows updates and clears from another workspace tab', async () => {
    localStorage.setItem(STORAGE_KEY, 'unreadable');
    render(<AnalyticsDashboard />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Workspace storage is unreadable');
    expect(screen.getByRole('button', { name: 'Export Telemetry JSON' })).toBeDisabled();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('unreadable');
    pick('Live Workspace');
    localStorage.setItem(STORAGE_KEY, JSON.stringify(savedWorkspace()));
    fireEvent(window, new StorageEvent('storage', { key: STORAGE_KEY }));
    expect(ledger().getByRole('rowheader', { name: 'Architecture review' })).toBeInTheDocument();
    localStorage.clear();
    fireEvent(window, new StorageEvent('storage', { key: null }));
    expect(screen.getByText('No saved threads yet.')).toBeInTheDocument();
  });

  it('exports the selected report as JSON without copying conversation content or benchmark references', async () => {
    const makeUrl = vi.fn<(blob: Blob) => string>(() => 'blob:telemetry-download');
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = makeUrl;
        static revokeObjectURL = revoke;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    localStorage.setItem(STORAGE_KEY, JSON.stringify(savedWorkspace()));
    render(<AnalyticsDashboard />);
    await screen.findByText('Workspace snapshot');
    pick('24h');
    pick('Export Telemetry JSON');
    expect(click.mock.contexts[0]).toHaveProperty(
      'download',
      expect.stringMatching(/^kavora-telemetry-workspace-24h-.+\.json$/),
    );
    const blob = makeUrl.mock.calls[0][0];
    expect(blob.type).toBe('application/json');
    const json = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    expect(JSON.parse(json)).toMatchObject({
      source: 'workspace',
      range: '24h',
      threads: [{ title: 'Copy edit' }],
      totals: { promptTokens: 5, medianFirstTokenMs: null },
    });
    expect(json).not.toContain('"content"');
    expect(json).not.toContain('Architecture review');
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:telemetry-download'));
  });
});
