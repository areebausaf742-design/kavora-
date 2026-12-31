import { describe, expect, it } from 'vitest';
import {
  addMemory,
  createMemoryItem,
  updateMemory,
  parseMemories,
  MEMORY_VAULT_MAX_ITEMS,
  MEMORY_ITEM_CONTENT_MAX_LENGTH,
} from '@/features/memory/memory-store';
import { parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';
import { checkEntityNumberOverlap } from '@/server/research/claim-verifier';
import { POST as speculate } from '@/app/api/chat/speculate/route';
import { POST as ragQuery } from '@/app/api/rag/query/route';

const memory = (content = 'note') => createMemoryItem({ title: '', category: 'Persona', content });

describe('memory vault never writes a vault it cannot read back', () => {
  it('caps the item count and the content length on the write path', () => {
    let items = Array.from({ length: MEMORY_VAULT_MAX_ITEMS - 1 }, () => memory());
    items = addMemory(items, { title: '', category: 'Persona', content: 'last' });
    expect(parseMemories(JSON.stringify(items))).toHaveLength(MEMORY_VAULT_MAX_ITEMS);
    expect(addMemory(items, { title: '', category: 'Persona', content: 'one too many' })).toBe(
      items,
    );
    const huge = addMemory([], {
      title: '',
      category: 'Persona',
      content: 'x'.repeat(MEMORY_ITEM_CONTENT_MAX_LENGTH + 5),
    });
    expect(huge[0]!.content).toHaveLength(MEMORY_ITEM_CONTENT_MAX_LENGTH);
    expect(parseMemories(JSON.stringify(huge))).toHaveLength(1);
    const edited = updateMemory(huge, huge[0]!.id, {
      content: 'y'.repeat(MEMORY_ITEM_CONTENT_MAX_LENGTH + 5),
      title: 't'.repeat(600),
    });
    expect(parseMemories(JSON.stringify(edited))).toHaveLength(1);
  });
});

describe('workspace snapshot tolerates one over-long message', () => {
  it('clips the long turn and keeps every thread', () => {
    const snapshot = {
      version: 1,
      activeId: 't1',
      modelId: 'kavora-auto',
      threads: [
        {
          id: 't1',
          title: 'Thread',
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          group: 'Today',
          modelId: 'kavora-auto',
        },
      ],
      conversations: {
        t1: [
          {
            id: 'm1',
            role: 'user',
            content: 'hi',
            createdAt: '2026-01-01T00:00:00.000Z',
            status: 'complete',
          },
          {
            id: 'm2',
            role: 'assistant',
            content: 'a'.repeat(100_001),
            createdAt: '2026-01-01T00:00:00.000Z',
            status: 'complete',
          },
        ],
      },
    };
    const parsed = parseWorkspace(JSON.stringify(snapshot));
    expect(parsed).not.toBeNull();
    expect(parsed!.threads).toHaveLength(1);
    expect(parsed!.conversations['t1']![1]!.content).toHaveLength(100_000);
    expect(parsed!.conversations['t1']![0]!.content).toBe('hi');
  });
});

describe('claim verifier compares whole numbers and entities', () => {
  it('rejects numbers that are only substrings of the quote', () => {
    expect(
      checkEntityNumberOverlap('The bridge is 5 km long', 'Construction began in 2015.').ok,
    ).toBe(false);
    expect(checkEntityNumberOverlap('Profits rose 1%', 'Profits rose 11%.').ok).toBe(false);
    expect(checkEntityNumberOverlap('Profits rose 11%', 'Profits rose 11% in 2015.').ok).toBe(true);
  });
});

describe('quota-spending cookie routes reject cross-site requests', () => {
  it('speculate and rag/query answer 403 before doing any work', async () => {
    const cross = new Request('http://localhost:3000/api/chat/speculate', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await speculate(cross)).status).toBe(403);
    const cross2 = new Request('http://localhost:3000/api/rag/query', {
      method: 'POST',
      headers: { origin: 'https://evil.example', 'content-type': 'application/json' },
      body: '{}',
    });
    expect((await ragQuery(cross2)).status).toBe(403);
  });
});
