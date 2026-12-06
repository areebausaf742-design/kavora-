import { z } from 'zod';
import type { Message, Thread } from '@/types/workspace';

/**
 * Kavora share links.
 *
 * A share link carries a read-only copy of one conversation inside the URL
 * fragment (`/share#t=<token>`), so the transcript never reaches a server,
 * a CDN log, or a referrer header — only people who hold the link can read
 * it. The payload is deliberately reduced to what the reader needs: roles,
 * message text, and code artifacts. Reasoning traces and attachment
 * metadata are stripped before encoding (see tests/share-link.test.ts).
 *
 * Pure module: no DOM, no network. The DOM-facing helpers live in
 * `src/lib/share-actions.ts`.
 */

export const SHARE_PAYLOAD_VERSION = 1 as const;

/** Longest token we will build or parse. Keeps links safe for chat apps. */
export const MAX_SHARE_TOKEN_LENGTH = 32_000;

export type ShareMessage = {
  role: 'user' | 'assistant';
  content: string;
  artifact?: { title: string; language: string; code: string };
};

export type SharePayload = {
  v: typeof SHARE_PAYLOAD_VERSION;
  title: string;
  modelId: string;
  createdAt: string;
  messages: ShareMessage[];
};

/** Raised instead of minting a link no browser or messenger would carry. */
export class ShareLinkTooLargeError extends Error {
  constructor() {
    super('This conversation is too large for a share link.');
    this.name = 'ShareLinkTooLargeError';
  }
}

const shareMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  artifact: z
    .object({ title: z.string(), language: z.string(), code: z.string() })
    .optional(),
});

const sharePayloadSchema = z.object({
  v: z.literal(SHARE_PAYLOAD_VERSION),
  title: z.string(),
  modelId: z.string(),
  createdAt: z.string(),
  messages: z.array(shareMessageSchema).max(500),
});

/**
 * Reduce a workspace thread to its shareable form. Thoughts and attachment
 * metadata are intentionally dropped: a shared transcript shows the
 * conversation, not internal traces or local file details.
 */
export function createSharePayload(
  thread: Pick<Thread, 'title' | 'modelId'> & { updatedAt?: string },
  messages: readonly Message[],
): SharePayload {
  return {
    v: SHARE_PAYLOAD_VERSION,
    title: thread.title.trim() || 'Untitled conversation',
    modelId: thread.modelId,
    createdAt: thread.updatedAt ?? new Date().toISOString(),
    messages: messages.map((message) => ({
      role: message.role,
      content: message.content,
      ...(message.artifact
        ? {
            artifact: {
              title: message.artifact.title,
              language: message.artifact.language,
              code: message.artifact.code,
            },
          }
        : {}),
    })),
  };
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(token: string): Uint8Array {
  const padded = token.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Encode a payload into a URL-safe token. Throws when the link would not fit. */
export function encodeShareToken(payload: SharePayload): string {
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const token = toBase64Url(bytes);
  if (token.length > MAX_SHARE_TOKEN_LENGTH) throw new ShareLinkTooLargeError();
  return token;
}

export type ShareDecodeResult =
  | { ok: true; payload: SharePayload }
  | { ok: false; reason: 'invalid' | 'too-large' };

/** Parse an untrusted token back into a payload. Never throws. */
export function decodeShareToken(token: string): ShareDecodeResult {
  if (!token || token.length > MAX_SHARE_TOKEN_LENGTH) {
    return { ok: false, reason: token ? 'too-large' : 'invalid' };
  }
  if (!/^[A-Za-z0-9_-]+$/.test(token)) return { ok: false, reason: 'invalid' };
  try {
    const json = new TextDecoder().decode(fromBase64Url(token));
    const parsed: unknown = JSON.parse(json);
    const validated = sharePayloadSchema.safeParse(parsed);
    if (!validated.success) return { ok: false, reason: 'invalid' };
    return { ok: true, payload: validated.data };
  } catch {
    return { ok: false, reason: 'invalid' };
  }
}

/** Build the absolute share URL. The token rides in the fragment, not the query. */
export function buildShareUrl(origin: string, token: string): string {
  return `${origin.replace(/\/+$/, '')}/share#t=${token}`;
}

/** Pull a token out of a `/share` location hash (`#t=<token>`). */
export function parseShareTokenFromHash(hash: string): string | null {
  const match = /^#t=([A-Za-z0-9_-]+)$/.exec(hash);
  return match?.[1] ?? null;
}