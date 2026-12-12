// @vitest-environment jsdom
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseWorkspace } from '@/lib/workspace-storage';
import {
  buildShareUrl,
  decodeShareToken,
  encodeShareToken,
  parseShareTokenFromHash,
} from '@/lib/share-link';
import { sitemapEntries } from '@/lib/site';

/**
 * Regression coverage for the Artifact feature removal.
 *
 * These assertions are the guard rails for that product decision: ordinary
 * chat still works, legacy Artifact data still loads without crashing, share
 * links minted before the removal still open, and no Artifact route, tool,
 * component, style hook or runtime module can come back.
 */

const root = process.cwd();
const read = (relative: string) => readFileSync(join(root, relative), 'utf8');

const legacySnapshot = () => ({
  version: 1,
  threads: [
    {
      id: 'legacy-thread',
      title: 'Conversation with a retired artifact',
      group: 'Today',
      modelId: 'kavora',
      updatedAt: '2026-11-30T00:00:00.000Z',
    },
  ],
  conversations: {
    'legacy-thread': [
      { id: 'm1', role: 'user', content: 'Write me a helper.' },
      {
        id: 'm2',
        role: 'assistant',
        content: 'Here it is.',
        thoughts: ['keep it small'],
        status: 'complete',
        artifact: {
          id: 'art-1',
          title: 'helper.ts',
          language: 'typescript',
          code: 'export const x = 1;',
        },
      },
    ],
  },
  activeId: 'legacy-thread',
  modelId: 'kavora',
  settings: { systemInstructions: '', defaultExtendedThinking: false },
});

beforeEach(() => localStorage.clear());

describe('legacy Artifact data loads as ordinary chat', () => {
  it('drops the retired per-message artifact field instead of failing validation', () => {
    const parsed = parseWorkspace(JSON.stringify(legacySnapshot()));
    expect(parsed).not.toBeNull();
    const messages = parsed!.conversations['legacy-thread'];
    expect(messages).toHaveLength(2);
    expect(messages[1].content).toBe('Here it is.');
    expect(messages[1].thoughts).toEqual(['keep it small']);
    expect(messages[1]).not.toHaveProperty('artifact');
    // Every unrelated field of the conversation survives the migration.
    expect(parsed!.threads.map((thread) => thread.id)).toEqual(['legacy-thread']);
    expect(parsed!.activeId).toBe('legacy-thread');
  });

  it('still opens share links minted while artifacts were part of the payload', () => {
    const legacyPayload = {
      v: 1,
      title: 'Shared before the removal',
      modelId: 'kavora',
      createdAt: '2026-11-30T00:00:00.000Z',
      messages: [
        { role: 'user', content: 'Show me the plan.' },
        {
          role: 'assistant',
          content: 'Here is the plan.',
          artifact: { title: 'plan.ts', language: 'typescript', code: 'export {}' },
        },
      ],
    };
    const token = encodeShareToken(legacyPayload as never);
    const decoded = decodeShareToken(token);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.payload.messages).toEqual([
      { role: 'user', content: 'Show me the plan.' },
      { role: 'assistant', content: 'Here is the plan.' },
    ]);
    expect(buildShareUrl('https://kavora.test/', token)).toContain('/share#t=');
    expect(parseShareTokenFromHash(`#t=${token}`)).toBe(token);
  });
});

describe('no Artifact runtime surface remains reachable', () => {
  it('has no Artifact route, studio page or workbench component on disk', () => {
    for (const path of [
      'src/app/api/artifacts',
      'src/app/artifacts',
      'src/components/chat/WorkbenchPanel.tsx',
    ]) {
      expect(existsSync(join(root, path)), path).toBe(false);
    }
  });

  it('keeps the artifact stream event out of the chat SSE contract', () => {
    expect(read('src/lib/ai/types.ts')).not.toMatch(/type:\s*'artifact'/);
  });

  it('keeps /artifacts out of the sitemap and product navigation', () => {
    const urls = sitemapEntries().map((entry) => entry.url);
    expect(urls.some((url) => url.includes('/artifacts'))).toBe(false);
    for (const path of [
      'src/lib/site.ts',
      'src/lib/telemetry/ux-friction.ts',
      'src/components/layout/Sidebar.tsx',
    ]) {
      expect(read(path), path).not.toContain('/artifacts');
    }
  });

  it('leaves no artifact CSS hooks behind for the removed workbench', () => {
    for (const path of ['src/styles/shell.css', 'src/styles/motion.css', 'src/app/globals.css']) {
      const css = read(path);
      expect(css, path).not.toMatch(/\.kv-artifact-/);
      expect(css, path).not.toMatch(/\.artifact-dialog/);
    }
  });
});
