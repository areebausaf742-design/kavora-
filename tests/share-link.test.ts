import { describe, expect, it } from 'vitest';
import {
  buildShareUrl,
  createSharePayload,
  decodeShareToken,
  encodeShareToken,
  MAX_SHARE_TOKEN_LENGTH,
  parseShareTokenFromHash,
} from '@/lib/share-link';
import type { Message } from '@/types/workspace';

const thread = {
  id: 't-1',
  title: 'Product launch roadmap',
  modelId: 'pro',
  updatedAt: '2026-11-28T06:00:00Z',
  group: 'Today' as const,
};

const messages: Message[] = [
  { id: 'm1', role: 'user', content: 'How should we sequence the launch?' },
  {
    id: 'm2',
    role: 'assistant',
    content: 'Ship the narrow wedge first.',
    thoughts: ['internal reasoning that must never be shared', 'second step'],
    attachments: [
      {
        id: 'a1',
        name: 'draft.png',
        kind: 'image',
        size: 1024,
        mimeType: 'image/png',
        previewUrl: 'blob:in-memory-thumbnail',
      },
    ],
    artifact: {
      id: 'art1',
      title: 'launch-plan.ts',
      language: 'typescript',
      code: 'export const plan = "ship";',
    },
  },
];

describe('share payload', () => {
  it('round-trips title, content and artifacts through encode/decode', () => {
    const payload = createSharePayload(thread, messages);
    const token = encodeShareToken(payload);
    const decoded = decodeShareToken(token);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) return;
    expect(decoded.payload.title).toBe('Product launch roadmap');
    expect(decoded.payload.modelId).toBe('pro');
    expect(decoded.payload.messages).toHaveLength(2);
    expect(decoded.payload.messages[0]).toEqual({
      role: 'user',
      content: 'How should we sequence the launch?',
    });
    expect(decoded.payload.messages[1]?.artifact).toEqual({
      title: 'launch-plan.ts',
      language: 'typescript',
      code: 'export const plan = "ship";',
    });
  });

  it('strips reasoning traces and attachment metadata from shared payloads', () => {
    const payload = createSharePayload(thread, messages);
    const encoded = JSON.stringify(payload);
    expect(encoded).not.toContain('internal reasoning');
    expect(encoded).not.toContain('blob:in-memory-thumbnail');
    expect(encoded).not.toContain('draft.png');
    expect(Object.keys(payload.messages[1] ?? {})).toEqual(['role', 'content', 'artifact']);
  });

  it('builds a fragment link so payloads never reach server logs', () => {
    const token = encodeShareToken(createSharePayload(thread, messages));
    const url = buildShareUrl('https://kavora-lyart.vercel.app/', token);
    expect(url.startsWith('https://kavora-lyart.vercel.app/share#t=')).toBe(true);
    expect(url).not.toContain('?');
    expect(parseShareTokenFromHash(`#t=${token}`)).toBe(token);
  });
});

describe('share token validation', () => {
  it('rejects tokens that are not valid base64url JSON', () => {
    expect(decodeShareToken('not-a-token').ok).toBe(false);
    expect(decodeShareToken('').ok).toBe(false);
    expect(decodeShareToken(btoa('{"v":1')).ok).toBe(false);
  });

  it('rejects payloads with the wrong version or the wrong shape', () => {
    const wrongVersion = btoa(JSON.stringify({ v: 2, title: 'x', modelId: 'y', messages: [] }));
    expect(decodeShareToken(wrongVersion).ok).toBe(false);
    const wrongShape = btoa(JSON.stringify({ v: 1, title: 'x', modelId: 'y', messages: 'nope' }));
    expect(decodeShareToken(wrongShape).ok).toBe(false);
  });

  it('refuses to decode tokens above the size cap', () => {
    const oversized = 'a'.repeat(MAX_SHARE_TOKEN_LENGTH + 1);
    const decoded = decodeShareToken(oversized);
    expect(decoded.ok).toBe(false);
    if (decoded.ok) return;
    expect(decoded.reason).toBe('too-large');
  });

  it('throws a typed error instead of building an unusable giant link', () => {
    const longMessages: Message[] = [
      { id: 'big', role: 'assistant', content: 'x'.repeat(100_000) },
      { id: 'big2', role: 'assistant', content: 'y'.repeat(100_000) },
    ];
    expect(() => encodeShareToken(createSharePayload(thread, longMessages))).toThrow(
      /too large/i,
    );
  });
});