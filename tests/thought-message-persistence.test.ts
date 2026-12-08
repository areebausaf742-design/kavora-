/**
 * The raw chain-of-thought transcript and its measured duration must survive
 * both persistence surfaces: the threads API (bounded optional message fields)
 * and the local workspace snapshot (re-validated on parse). Neither may accept
 * malformed values.
 */
import { describe, expect, it } from 'vitest';
import { parseCreateThreadInput } from '@/server/db/repository';
import { parseWorkspace } from '@/lib/workspace-storage';

const snapshot = (messages: unknown[]) =>
  JSON.stringify({
    version: 1,
    threads: [
      {
        id: 't1',
        title: 'COT',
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

describe('thought transcript on the threads API', () => {
  it('accepts optional thought and thoughtMs on a message', () => {
    const parsed = parseCreateThreadInput({
      title: 'COT',
      messages: [
        {
          role: 'assistant',
          content: 'The answer is 42.',
          thoughts: [],
          status: 'complete',
          thought: 'First check the edge cases.',
          thoughtMs: 4200,
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.messages[0]?.thought).toBe('First check the edge cases.');
    expect(parsed.value.messages[0]?.thoughtMs).toBe(4200);
  });

  it('rejects a malformed thoughtMs', () => {
    const parsed = parseCreateThreadInput({
      title: 'COT',
      messages: [{ role: 'assistant', content: 'A', thoughtMs: -5 }],
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.issues.some((issue) => issue.path === 'messages[0].thoughtMs')).toBe(true);
  });

  it('rejects a non-string thought transcript', () => {
    const parsed = parseCreateThreadInput({
      title: 'COT',
      messages: [{ role: 'assistant', content: 'A', thought: 42 }],
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.issues.some((issue) => issue.path === 'messages[0].thought')).toBe(true);
  });
});

describe('thought transcript in the workspace snapshot', () => {
  it('round-trips thought and thoughtMs through parseWorkspace', () => {
    const parsed = parseWorkspace(
      snapshot([
        {
          id: 'a1',
          role: 'assistant',
          content: 'The answer is 42.',
          status: 'complete',
          thought: 'First check the edge cases.',
          thoughtMs: 4200,
        },
      ]),
    );
    expect(parsed).not.toBeNull();
    const message = parsed!.conversations.t1![0]!;
    expect(message.thought).toBe('First check the edge cases.');
    expect(message.thoughtMs).toBe(4200);
  });

  it('rejects a snapshot with a malformed thought field', () => {
    expect(
      parseWorkspace(
        snapshot([
          {
            id: 'a1',
            role: 'assistant',
            content: 'A',
            status: 'complete',
            thoughtMs: 'soon',
          },
        ]),
      ),
    ).toBeNull();
  });
});
