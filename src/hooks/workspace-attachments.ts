import { isStorageBackedAttachment, type ProcessedAttachment } from '@/features/attachments/contracts';

export const ATTACHMENT_REPLAY_TURNS = 8;
/** Rough ceiling on retained processed payloads (images dominate this). */
export const ATTACHMENT_REPLAY_BYTES = 64 * 1024 * 1024;

/**
 * The snapshot that is safe to persist. Live turns carry in-memory thumbnails
 * (a vision-normalized JPEG can be several megabytes); writing those into
 * localStorage both threatens the ~5 MB quota and would freeze stale images
 * into every later reload. Display metadata is kept, the bytes are not.
 */
/**
 * Photo attachments are uploaded to private Storage and referenced by opaque
 * ids. A retry is only allowed to reuse those ids inside the server's 24-hour
 * window; beyond it the upload is gone and the user must attach it again.
 *
 * The browser cannot verify expiry itself (the timestamp is server-owned), so
 * any photo older than the documented window is dropped from the replay and the
 * turn is not silently retried as if the photo were still attached.
 */
export const ATTACHMENT_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000;
const ATTACHMENT_SENT_AT = new WeakMap<ProcessedAttachment, number>();

export function stampAttachment(attachment: ProcessedAttachment): ProcessedAttachment {
  if (isStorageBackedAttachment(attachment)) ATTACHMENT_SENT_AT.set(attachment, Date.now());
  return attachment;
}

export function retryableAttachmentPayloads(attachments: ProcessedAttachment[]): ProcessedAttachment[] {
  const now = Date.now();
  return attachments.filter((attachment) => {
    // Payload-bearing files replay from memory forever; Storage references are
    // only valid inside the server's 24-hour window (any kind, not just photos).
    if (!isStorageBackedAttachment(attachment)) return true;
    const sentAt = ATTACHMENT_SENT_AT.get(attachment);
    return sentAt !== undefined && now - sentAt < ATTACHMENT_RETRY_WINDOW_MS;
  });
}

