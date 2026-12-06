/**
 * DOM-facing share & export actions.
 *
 * Thin browser layer on top of the pure engines:
 * - `copyShareLink` clips a `/share#t=` read-only transcript link.
 * - `downloadThreadMarkdown` reuses the session export engine unchanged.
 */

import {
  ShareLinkTooLargeError,
  buildShareUrl,
  createSharePayload,
  encodeShareToken,
} from '@/lib/share-link';
import { buildMarkdownExport, downloadTextFile } from '@/lib/session-io';
import type { Message, Thread } from '@/types/workspace';

export type ShareLinkResult = { status: 'copied' } | { status: 'too-large' } | { status: 'failed' };

/** Copy a share link for one conversation to the clipboard. */
export async function copyShareLink(
  thread: Pick<Thread, 'id' | 'title' | 'modelId' | 'updatedAt'>,
  messages: readonly Message[],
  origin: string = typeof window === 'undefined' ? '' : window.location.origin,
): Promise<ShareLinkResult> {
  try {
    const token = encodeShareToken(createSharePayload(thread, messages));
    await navigator.clipboard.writeText(buildShareUrl(origin, token));
    return { status: 'copied' };
  } catch (error) {
    if (error instanceof ShareLinkTooLargeError) return { status: 'too-large' };
    return { status: 'failed' };
  }
}

/** Download one conversation as publication-ready Markdown. */
export function downloadThreadMarkdown(
  thread: Pick<Thread, 'id' | 'title' | 'modelId' | 'updatedAt'>,
  messages: readonly Message[],
): void {
  const built = buildMarkdownExport({ thread, messages });
  downloadTextFile(built.filename, built.content, built.mimeType);
}