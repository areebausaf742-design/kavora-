import { renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  findMatchingShortcut,
  formatShortcutDisplay,
  isEditableTarget,
  isMacPlatform,
  matchesShortcut,
  SHORTCUT_MAP,
  SHORTCUT_REGISTRY,
  shouldHandleShortcut,
  useShortcuts,
  type ShortcutEventLike,
} from '@/hooks/use-shortcuts';
import {
  createExportedSession,
  exportSessionToJson,
  exportSessionToMarkdown,
  getExportFilename,
  isExportedSession,
  parseSessionJson,
  SESSION_EXPORT_VERSION,
  validateExportedSession,
  type ExportedSession,
} from '@/lib/session-export';
import {
  estimateCodeTokens,
  estimateCost,
  estimateMarkdownTokens,
  estimateMessageTokens,
  estimateMessagesTokens,
  estimateSessionCost,
  estimateTokens,
  formatCompactTokens,
  formatCost,
  formatTelemetryLabel,
  getContextUsage,
  getModelPricing,
  MAX_CONTEXT_TOKENS,
  MODEL_PRICING,
} from '@/lib/token-estimator';
import type { Message } from '@/types/workspace';

function keyEvent(partial: Partial<ShortcutEventLike> & { key: string }): ShortcutEventLike {
  return {
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    defaultPrevented: false,
    target: null,
    ...partial,
  };
}

const sampleMessages: Message[] = [
  { id: 'm1', role: 'user', content: 'Help me plan a launch.' },
  {
    id: 'm2',
    role: 'assistant',
    content: 'Here is a focused plan.',
    thoughts: ['Identify the constraint.', 'Sequence the milestones.'],
    artifact: {
      id: 'a1',
      title: 'plan.ts',
      language: 'typescript',
      code: 'export const plan = ["discover", "craft", "learn"];',
    },
    status: 'complete',
  },
  { id: 'm3', role: 'user', content: 'What should we measure?' },
  { id: 'm4', role: 'assistant', content: 'Measure the return visit.', status: 'complete' },
];

const sampleThread = {
  id: 'thread-1',
  title: 'Product launch roadmap',
  modelId: 'pro',
  updatedAt: '2026-11-28T06:00:00.000Z',
  group: 'Pinned',
};

const sampleSession: ExportedSession = createExportedSession({
  thread: sampleThread,
  messages: sampleMessages,
  exportedAt: '2026-11-28T07:00:00.000Z',
});

describe('token estimator', () => {
  it('estimates zero tokens for empty or whitespace-only text', () => {
    expect(estimateTokens('')).toBe(0);
    expect(estimateTokens('   \n\t  ')).toBe(0);
    expect(estimateCodeTokens('')).toBe(0);
    expect(estimateCodeTokens('   ')).toBe(0);
    expect(estimateMarkdownTokens('')).toBe(0);
    expect(estimateMarkdownTokens('   ')).toBe(0);
  });

  it('estimates at least one token for any non-empty text', () => {
    expect(estimateTokens('a')).toBe(1);
    expect(estimateTokens('hi')).toBe(1);
    expect(estimateCodeTokens('x')).toBe(1);
  });

  it('scales linearly with character count at ~4 chars per token', () => {
    expect(estimateTokens('a'.repeat(4))).toBe(1);
    expect(estimateTokens('a'.repeat(5))).toBe(2);
    expect(estimateTokens('a'.repeat(100))).toBe(25);
    expect(estimateTokens('a'.repeat(1000))).toBe(250);
  });

  it('handles unicode and emoji without throwing', () => {
    expect(estimateTokens('héllo wörld')).toBeGreaterThan(0);
    expect(estimateTokens('\u{1F680} launch')).toBeGreaterThan(0);
    expect(estimateTokens('日本語のテキスト')).toBeGreaterThan(0);
  });

  it('estimates code more densely than prose', () => {
    const code = 'const x = a + b; // compute';
    expect(estimateCodeTokens(code)).toBeGreaterThan(estimateTokens(code));
    expect(estimateCodeTokens('a'.repeat(70))).toBe(20);
  });

  it('parses fenced code blocks in Markdown with the code rate', () => {
    const markdown = ['Hello world', '', '```ts', 'const a = 1;', '```', '', 'Done.'].join('\n');
    const total = estimateMarkdownTokens(markdown);
    expect(total).toBe(
      estimateTokens('Hello world\n\n') + estimateCodeTokens('const a = 1;\n') + estimateTokens('\n\nDone.'),
    );
  });

  it('treats an unclosed fence as code to the end of the document', () => {
    const markdown = 'Intro\n\n```python\nprint("hi")';
    expect(estimateMarkdownTokens(markdown)).toBe(
      estimateTokens('Intro\n\n') + estimateCodeTokens('print("hi")'),
    );
  });

  it('adds per-message overhead and includes thoughts and artifacts', () => {
    const plain = estimateMessageTokens({ role: 'user', content: 'hello' });
    expect(plain).toBe(4 + estimateTokens('hello'));
    const withThoughts = estimateMessageTokens({
      role: 'assistant',
      content: 'hello',
      thoughts: ['thinking step'],
    });
    expect(withThoughts).toBe(plain + estimateTokens('thinking step'));
    const withArtifact = estimateMessageTokens({
      role: 'assistant',
      content: 'hello',
      artifact: { code: 'const a = 1;', language: 'typescript' },
    });
    expect(withArtifact).toBe(plain + 8 + estimateCodeTokens('const a = 1;'));
  });

  it('sums multi-turn message arrays and handles empty arrays', () => {
    expect(estimateMessagesTokens([])).toBe(0);
    const messages = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi there' },
    ];
    expect(estimateMessagesTokens(messages)).toBe(
      estimateMessageTokens(messages[0]) + estimateMessageTokens(messages[1]),
    );
  });

  it('computes context utilization against the 128k window', () => {
    expect(MAX_CONTEXT_TOKENS).toBe(128_000);
    const half = getContextUsage(64_000);
    expect(half.usedPercentage).toBeCloseTo(50, 5);
    expect(half.remainingTokens).toBe(64_000);
    expect(half.remainingPercentage).toBeCloseTo(50, 5);
    expect(half.isNearLimit).toBe(false);
    expect(half.isOverLimit).toBe(false);
    const full = getContextUsage(128_000);
    expect(full.usedPercentage).toBeCloseTo(100, 5);
    expect(full.remainingTokens).toBe(0);
    expect(full.isOverLimit).toBe(false);
    const over = getContextUsage(200_000);
    expect(over.usedPercentage).toBeGreaterThan(100);
    expect(over.isOverLimit).toBe(true);
    expect(over.remainingTokens).toBe(0);
  });

  it('flags near-limit usage at 90% and supports custom windows', () => {
    expect(getContextUsage(115_200).isNearLimit).toBe(true);
    expect(getContextUsage(100_000).isNearLimit).toBe(false);
    const custom = getContextUsage(500, 1000);
    expect(custom.usedPercentage).toBeCloseTo(50, 5);
    expect(custom.maxTokens).toBe(1000);
  });

  it('sanitizes invalid token counts', () => {
    expect(getContextUsage(0).usedPercentage).toBe(0);
    expect(getContextUsage(-50).tokens).toBe(0);
    expect(getContextUsage(Number.NaN).tokens).toBe(0);
    expect(getContextUsage(10, 0).maxTokens).toBe(MAX_CONTEXT_TOKENS);
  });

  it('formats compact token counts', () => {
    expect(formatCompactTokens(0)).toBe('0');
    expect(formatCompactTokens(950)).toBe('950');
    expect(formatCompactTokens(999)).toBe('999');
    expect(formatCompactTokens(1000)).toBe('1k');
    expect(formatCompactTokens(1400)).toBe('1.4k');
    expect(formatCompactTokens(1500)).toBe('1.5k');
    expect(formatCompactTokens(128_000)).toBe('128k');
    expect(formatCompactTokens(1_200_000)).toBe('1.2M');
    expect(formatCompactTokens(-10)).toBe('0');
  });

  it('formats telemetry labels like "1.4k / 128k ctx · 1.1%"', () => {
    expect(formatTelemetryLabel(1400)).toBe('1.4k / 128k ctx · 1.1%');
    expect(formatTelemetryLabel(0)).toBe('0 / 128k ctx · 0.0%');
    expect(formatTelemetryLabel(64_000)).toBe('64k / 128k ctx · 50.0%');
    expect(formatTelemetryLabel(128_000)).toBe('128k / 128k ctx · 100.0%');
    expect(formatTelemetryLabel(500, 1000)).toBe('500 / 1k ctx · 50.0%');
  });

  it('estimates cost from per-million pricing', () => {
    const pricing = { inputPerMillionUsd: 5, outputPerMillionUsd: 15 };
    expect(estimateCost(0, 0, pricing)).toBe(0);
    expect(estimateCost(1_000_000, 0, pricing)).toBeCloseTo(5, 10);
    expect(estimateCost(0, 1_000_000, pricing)).toBeCloseTo(15, 10);
    expect(estimateCost(500_000, 500_000, pricing)).toBeCloseTo(10, 10);
    expect(estimateCost(-100, -100, pricing)).toBe(0);
  });

  it('exposes a pricing table and session cost helper', () => {
    expect(MODEL_PRICING.kavora.inputPerMillionUsd).toBeGreaterThan(0);
    expect(getModelPricing('pro')).toEqual(MODEL_PRICING.pro);
    expect(getModelPricing('unknown-model')).toEqual(MODEL_PRICING.kavora);
    const messages = [{ role: 'user', content: 'hello' }];
    const sessionCost = estimateSessionCost(messages, MODEL_PRICING.kavora, 1000);
    expect(sessionCost.inputTokens).toBe(estimateMessagesTokens(messages));
    expect(sessionCost.outputTokens).toBe(1000);
    expect(sessionCost.totalUsd).toBeCloseTo(
      estimateCost(sessionCost.inputTokens, 1000, MODEL_PRICING.kavora),
      10,
    );
  });

  it('formats costs for display', () => {
    expect(formatCost(0)).toBe('$0.00');
    expect(formatCost(0.0035)).toBe('$0.0035');
    expect(formatCost(1.25)).toBe('$1.25');
    expect(formatCost(Number.NaN)).toBe('$0.00');
  });
});

describe('session export', () => {
  it('creates a versioned session with metadata counts', () => {
    expect(sampleSession.version).toBe(SESSION_EXPORT_VERSION);
    expect(sampleSession.thread.title).toBe('Product launch roadmap');
    expect(sampleSession.metadata).toEqual({
      messageCount: 4,
      userCount: 2,
      assistantCount: 2,
      artifactCount: 1,
    });
    expect(sampleSession.messages[1].thoughts).toEqual([
      'Identify the constraint.',
      'Sequence the milestones.',
    ]);
  });

  it('exports publication-ready Markdown with header, details, and fenced artifacts', () => {
    const markdown = exportSessionToMarkdown(sampleSession);
    expect(markdown).toContain('# Product launch roadmap');
    expect(markdown).toContain('Exported from Kavora');
    expect(markdown).toContain('Model: pro');
    expect(markdown).toContain('4 messages');
    expect(markdown).toContain('## User');
    expect(markdown).toContain('## Assistant');
    expect(markdown).toContain('<details>');
    expect(markdown).toContain('<summary>Reasoning trace (2 steps)</summary>');
    expect(markdown).toContain('- Identify the constraint.');
    expect(markdown).toContain('### Artifact: plan.ts');
    expect(markdown).toContain('```typescript');
    expect(markdown).toContain('export const plan');
    expect(markdown.endsWith('\n')).toBe(true);
  });

  it('omits reasoning traces and metadata when requested', () => {
    const markdown = exportSessionToMarkdown(sampleSession, {
      includeMetadata: false,
      includeThoughts: false,
    });
    expect(markdown).not.toContain('Exported from Kavora');
    expect(markdown).not.toContain('<details>');
    expect(markdown).toContain('### Artifact: plan.ts');
  });

  it('handles empty conversations in Markdown', () => {
    const markdown = exportSessionToMarkdown({
      thread: { id: 't', title: 'Empty', modelId: 'kavora', updatedAt: '2026-11-28T06:00:00.000Z' },
      messages: [],
    });
    expect(markdown).toContain('# Empty');
    expect(markdown).toContain('_No messages._');
  });

  it('uses a longer fence when artifact code contains backticks', () => {
    const markdown = exportSessionToMarkdown({
      thread: { id: 't', title: 'Ticks', modelId: 'kavora', updatedAt: '2026-11-28T06:00:00.000Z' },
      messages: [
        {
          id: 'm',
          role: 'assistant',
          content: 'see code',
          artifact: { id: 'a', title: 'ticks.md', language: 'markdown', code: '```\ninner\n```' },
        },
      ],
    });
    expect(markdown).toContain('````markdown');
  });

  it('round-trips through JSON export and import', () => {
    const json = exportSessionToJson(sampleSession);
    expect(() => JSON.parse(json)).not.toThrow();
    const restored = parseSessionJson(json);
    expect(restored).toEqual(sampleSession);
  });

  it('accepts raw Kavora input directly in both exporters', () => {
    const markdown = exportSessionToMarkdown({ thread: sampleThread, messages: sampleMessages });
    expect(markdown).toContain('## User');
    const json = exportSessionToJson({ thread: sampleThread, messages: sampleMessages });
    expect(parseSessionJson(json)).not.toBeNull();
  });

  it('validates well-formed sessions and requires every schema field', () => {
    expect(validateExportedSession(sampleSession)).toEqual({ valid: true, errors: [] });
    expect(isExportedSession(sampleSession)).toBe(true);
    expect(isExportedSession({ version: 1 })).toBe(false);
    expect(validateExportedSession({ ...sampleSession, metadata: undefined }).valid).toBe(false);
  });

  it('rejects invalid JSON and non-object payloads', () => {
    expect(parseSessionJson('not json')).toBeNull();
    expect(parseSessionJson('')).toBeNull();
    expect(validateExportedSession(null).valid).toBe(false);
    expect(validateExportedSession('string').valid).toBe(false);
    expect(validateExportedSession([]).valid).toBe(false);
  });

  it('rejects wrong versions and malformed threads', () => {
    const wrongVersion = { ...sampleSession, version: 99 };
    expect(validateExportedSession(wrongVersion).valid).toBe(false);
    expect(parseSessionJson(JSON.stringify(wrongVersion))).toBeNull();
    const badThread = { ...sampleSession, thread: { ...sampleSession.thread, id: '' } };
    expect(validateExportedSession(badThread).valid).toBe(false);
    const badDate = { ...sampleSession, exportedAt: 'not-a-date' };
    expect(validateExportedSession(badDate).valid).toBe(false);
    const badGroup = { ...sampleSession, thread: { ...sampleSession.thread, group: 'Nope' } };
    expect(validateExportedSession(badGroup).valid).toBe(false);
  });

  it('rejects invalid messages, artifacts, and metadata', () => {
    const badRole = {
      ...sampleSession,
      messages: [{ id: 'x', role: 'system', content: 'hi' }],
    };
    expect(validateExportedSession(badRole).valid).toBe(false);
    const badArtifact = {
      ...sampleSession,
      messages: [{ id: 'x', role: 'assistant', content: 'hi', artifact: { id: 'a' } }],
    };
    expect(validateExportedSession(badArtifact).valid).toBe(false);
    const badThoughts = {
      ...sampleSession,
      messages: [{ id: 'x', role: 'assistant', content: 'hi', thoughts: 'nope' }],
    };
    expect(validateExportedSession(badThoughts).valid).toBe(false);
    const badMetadata = { ...sampleSession, metadata: { ...sampleSession.metadata, messageCount: 999 } };
    expect(validateExportedSession(badMetadata).valid).toBe(false);
    const tooMany = {
      ...sampleSession,
      messages: Array.from({ length: 501 }, (_, i) => ({ id: `m${i}`, role: 'user', content: 'x' })),
      metadata: { messageCount: 501, userCount: 501, assistantCount: 0, artifactCount: 0 },
    };
    expect(validateExportedSession(tooMany).valid).toBe(false);
  });

  it('normalizes streaming status to stopped on import', () => {
    const streaming = {
      ...sampleSession,
      messages: [{ id: 'x', role: 'assistant', content: 'partial', status: 'streaming' }],
      metadata: { messageCount: 1, userCount: 0, assistantCount: 1, artifactCount: 0 },
    };
    const restored = parseSessionJson(JSON.stringify(streaming));
    expect(restored?.messages[0].status).toBe('stopped');
  });

  it('builds filesystem-safe export filenames', () => {
    expect(getExportFilename('Hello World!', 'md')).toBe('hello-world.md');
    expect(getExportFilename('  My   Chat  ', 'json')).toBe('my-chat.json');
    expect(getExportFilename('', 'md')).toBe('kavora-session.md');
    expect(getExportFilename('!!!', 'json')).toBe('kavora-session.json');
  });
});

describe('keyboard shortcuts', () => {
  it('exposes a complete registry for the help modal', () => {
    expect(SHORTCUT_REGISTRY).toHaveLength(8);
    const ids = SHORTCUT_REGISTRY.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(8);
    for (const entry of SHORTCUT_REGISTRY) {
      expect(entry.title.length).toBeGreaterThan(0);
      expect(entry.description.length).toBeGreaterThan(0);
      expect(entry.display.length).toBeGreaterThan(0);
      expect(entry.keys.length).toBeGreaterThan(0);
      expect(SHORTCUT_MAP[entry.id]).toEqual(entry);
    }
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+K');
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+B');
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+N');
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+.');
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+/');
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+,');
    expect(SHORTCUT_REGISTRY.map((entry) => entry.keys.join('+'))).toContain('Mod+Shift+Backspace');
  });

  it('matches Cmd/Ctrl+K, B, N, and period', () => {
    expect(matchesShortcut(keyEvent({ key: 'k', metaKey: true }), 'command-palette')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'k', ctrlKey: true }), 'command-palette')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'K', metaKey: true }), 'command-palette')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'b', metaKey: true }), 'toggle-sidebar')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'b', ctrlKey: true }), 'toggle-sidebar')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'n', metaKey: true }), 'new-chat')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: '.', metaKey: true }), 'toggle-workbench')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: '.', ctrlKey: true }), 'toggle-workbench')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: '/', metaKey: true }), 'shortcuts-dialog')).toBe(true);
    expect(matchesShortcut(keyEvent({ key: ',', ctrlKey: true }), 'settings-dialog')).toBe(true);
    expect(
      matchesShortcut(keyEvent({ key: 'E', metaKey: true, shiftKey: true }), 'toggle-extended'),
    ).toBe(true);
  });

  it('requires the modifier and rejects extra modifiers for single-key shortcuts', () => {
    expect(matchesShortcut(keyEvent({ key: 'k' }), 'command-palette')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'k', metaKey: true, shiftKey: true }), 'command-palette')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'k', metaKey: true, altKey: true }), 'command-palette')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'x', metaKey: true }), 'command-palette')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'b', metaKey: true }), 'command-palette')).toBe(false);
  });

  it('matches Cmd/Ctrl+Shift+Backspace only with both modifiers', () => {
    expect(
      matchesShortcut(keyEvent({ key: 'Backspace', metaKey: true, shiftKey: true }), 'stop-generation'),
    ).toBe(true);
    expect(
      matchesShortcut(keyEvent({ key: 'Backspace', ctrlKey: true, shiftKey: true }), 'stop-generation'),
    ).toBe(true);
    expect(matchesShortcut(keyEvent({ key: 'Backspace', metaKey: true }), 'stop-generation')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'Backspace', shiftKey: true }), 'stop-generation')).toBe(false);
    expect(matchesShortcut(keyEvent({ key: 'Backspace' }), 'stop-generation')).toBe(false);
  });

  it('detects editable targets', () => {
    expect(isEditableTarget(document.createElement('input'))).toBe(true);
    expect(isEditableTarget(document.createElement('textarea'))).toBe(true);
    expect(isEditableTarget(document.createElement('select'))).toBe(true);
    const editable = document.createElement('div');
    editable.contentEditable = 'true';
    expect(isEditableTarget(editable)).toBe(true);
    expect(isEditableTarget(document.createElement('div'))).toBe(false);
    expect(isEditableTarget(document.createElement('button'))).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
    expect(isEditableTarget(undefined)).toBe(false);
  });

  it('ignores keystrokes inside inputs unless explicitly allowed', () => {
    const input = document.createElement('input');
    expect(
      shouldHandleShortcut(keyEvent({ key: 'b', metaKey: true, target: input }), 'toggle-sidebar'),
    ).toBe(false);
    expect(
      shouldHandleShortcut(keyEvent({ key: 'n', metaKey: true, target: input }), 'new-chat'),
    ).toBe(false);
    expect(
      shouldHandleShortcut(keyEvent({ key: '.', metaKey: true, target: input }), 'toggle-workbench'),
    ).toBe(false);
    expect(
      shouldHandleShortcut(keyEvent({ key: 'k', metaKey: true, target: input }), 'command-palette'),
    ).toBe(true);
    expect(
      shouldHandleShortcut(
        keyEvent({ key: 'Backspace', metaKey: true, shiftKey: true, target: input }),
        'stop-generation',
      ),
    ).toBe(true);
    const textarea = document.createElement('textarea');
    expect(
      shouldHandleShortcut(keyEvent({ key: 'b', metaKey: true, target: textarea }), 'toggle-sidebar'),
    ).toBe(false);
  });

  it('ignores repeats and already-handled events', () => {
    expect(
      shouldHandleShortcut(keyEvent({ key: 'k', metaKey: true, repeat: true }), 'command-palette'),
    ).toBe(false);
    expect(
      shouldHandleShortcut(
        keyEvent({ key: 'k', metaKey: true, defaultPrevented: true }),
        'command-palette',
      ),
    ).toBe(false);
  });

  it('finds the matching shortcut for an event', () => {
    expect(findMatchingShortcut(keyEvent({ key: 'k', metaKey: true }))).toBe('command-palette');
    expect(findMatchingShortcut(keyEvent({ key: 'b', ctrlKey: true }))).toBe('toggle-sidebar');
    expect(findMatchingShortcut(keyEvent({ key: 'n', metaKey: true }))).toBe('new-chat');
    expect(findMatchingShortcut(keyEvent({ key: '.', metaKey: true }))).toBe('toggle-workbench');
    expect(findMatchingShortcut(keyEvent({ key: '/', metaKey: true }))).toBe('shortcuts-dialog');
    expect(findMatchingShortcut(keyEvent({ key: ',', metaKey: true }))).toBe('settings-dialog');
    expect(
      findMatchingShortcut(keyEvent({ key: 'Backspace', metaKey: true, shiftKey: true })),
    ).toBe('stop-generation');
    expect(findMatchingShortcut(keyEvent({ key: 'k' }))).toBeNull();
    expect(findMatchingShortcut(keyEvent({ key: 'x', metaKey: true }))).toBeNull();
  });

  it('formats shortcut displays per platform', () => {
    const palette = SHORTCUT_MAP['command-palette'];
    expect(formatShortcutDisplay(palette, true)).toBe('⌘K');
    expect(formatShortcutDisplay(palette, false)).toBe('Ctrl+K');
    const stop = SHORTCUT_MAP['stop-generation'];
    expect(formatShortcutDisplay(stop, true)).toBe('⌘⇧⌫');
    expect(formatShortcutDisplay(stop, false)).toBe('Ctrl+Shift+Backspace');
    expect(typeof isMacPlatform()).toBe('boolean');
  });

  it('invokes handlers for global keydowns and prevents the default', () => {
    const onNewChat = vi.fn();
    const { unmount } = renderHook(() => useShortcuts({ 'new-chat': onNewChat }));
    const event = new KeyboardEvent('keydown', {
      key: 'n',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(onNewChat).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    unmount();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }));
    expect(onNewChat).toHaveBeenCalledTimes(1);
  });

  it('does not fire disallowed shortcuts from inside inputs', () => {
    const onToggleSidebar = vi.fn();
    const onCommandPalette = vi.fn();
    const { unmount } = renderHook(() =>
      useShortcuts({ 'toggle-sidebar': onToggleSidebar, 'command-palette': onCommandPalette }),
    );
    const input = document.createElement('input');
    document.body.appendChild(input);
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', metaKey: true, bubbles: true }));
    expect(onToggleSidebar).not.toHaveBeenCalled();
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
    expect(onCommandPalette).toHaveBeenCalledTimes(1);
    document.body.removeChild(input);
    unmount();
  });

  it('respects the enabled flag', () => {
    const handler = vi.fn();
    const { unmount } = renderHook(() => useShortcuts({ 'new-chat': handler }, { enabled: false }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', metaKey: true, bubbles: true }));
    expect(handler).not.toHaveBeenCalled();
    unmount();
  });
});
