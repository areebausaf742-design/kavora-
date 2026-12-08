/**
 * Tool activity must survive a reload the way it was last seen: as a record of
 * what ran, never as a spinner that can no longer be settled. The snapshot is
 * user-writable local storage, so every field is re-validated and bounded.
 */
import { describe, expect, it } from 'vitest';
import { parseWorkspace } from '@/lib/workspace-storage';

const snapshot = (messages: unknown[]) =>
  JSON.stringify({
    version: 1,
    threads: [
      {
        id: 't1',
        title: 'Plugins',
        group: 'Today',
        modelId: 'kavora',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ],
    conversations: { t1: messages },
    activeId: 't1',
    modelId: 'kavora',
    settings: { systemInstructions: '', defaultExtendedThinking: false },
  });

const assistant = (extra: Record<string, unknown>) => ({
  id: 'a1',
  role: 'assistant',
  content: 'Issue 14 needs a maintainer.',
  status: 'complete',
  ...extra,
});

describe('tool activity in the workspace snapshot', () => {
  it('round-trips a settled activity with its label and duration', () => {
    const parsed = parseWorkspace(
      snapshot([
        assistant({
          tools: [
            {
              name: 'plugin_github_issues_list',
              provider: 'github',
              label: 'GitHub · issues list',
              state: 'succeeded',
              durationMs: 184,
            },
          ],
        }),
      ]),
    );
    expect(parsed?.conversations.t1?.[0]?.tools).toEqual([
      {
        name: 'plugin_github_issues_list',
        provider: 'github',
        label: 'GitHub · issues list',
        state: 'succeeded',
        durationMs: 184,
      },
    ]);
  });

  it('restores a run that was still going as skipped, never as a live spinner', () => {
    const parsed = parseWorkspace(
      snapshot([
        assistant({
          status: 'streaming',
          tools: [{ name: 'plugin_linear_issues_list', provider: 'linear', label: 'Linear · List issues', state: 'running' }],
        }),
      ]),
    );
    const restored = parsed?.conversations.t1?.[0];
    expect(restored?.status).toBe('stopped');
    expect(restored?.tools?.[0]?.state).toBe('skipped');
  });

  it('drops malformed entries and clamps an absurd duration', () => {
    const parsed = parseWorkspace(
      snapshot([
        assistant({
          tools: [
            { name: '', provider: 'github', label: 'x', state: 'succeeded' },
            { name: 'no-provider', label: 'x', state: 'succeeded' },
            {
              name: 'plugin_figma_files_read',
              provider: 'figma',
              label: 'Figma · Read file',
              state: 'succeeded',
              durationMs: 99_999_999,
            },
            { name: 'weird-state', provider: 'vercel', label: 'Vercel · deploys', state: 'exploded' },
          ],
        }),
      ]),
    );
    const tools = parsed?.conversations.t1?.[0]?.tools ?? [];
    expect(tools.map((tool) => tool.name)).toEqual([
      'plugin_figma_files_read',
      'weird-state',
    ]);
    expect(tools[0]?.durationMs).toBe(600_000);
    expect(tools[1]?.state).toBe('succeeded');
  });

  it('rejects a message whose tools are not a list, keeping the workspace readable', () => {
    const parsed = parseWorkspace(snapshot([assistant({ tools: 'not-a-list' })]));
    // A message carrying unusable activity is not silently rewritten into a
    // turn with different history: the snapshot fails validation instead.
    expect(parsed).toBeNull();
  });
});
