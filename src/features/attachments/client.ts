'use client';

import {
  ACCEPTED_ATTACHMENT_EXTENSIONS,
  MAX_ATTACHMENT_BYTES,
  MAX_ATTACHMENTS,
  type AttachmentMetadata,
  type AttachmentPayload,
  type ProcessedAttachment,
  validateAttachmentBatch,
  validateAttachment,
} from './contracts';

/**
 * Per-request raw-byte budget. A 3,000,000-byte batch Base64-encodes to about
 * 4 MB, leaving room for the JSON envelope under the shared 4 MiB request cap.
 */
export const MAX_UPLOAD_BATCH_BYTES = MAX_ATTACHMENT_BYTES;

export async function fileToAttachment(file: File): Promise<AttachmentPayload> {
  const validation = validateAttachment(file);
  if (!validation.ok) throw new Error(validation.message);
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`Could not read ${validation.name}.`));
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error(`Could not read ${validation.name}.`));
    reader.readAsDataURL(file);
  });
  return {
    id: crypto.randomUUID(),
    name: validation.name,
    mimeType: file.type || 'application/octet-stream',
    size: file.size,
    kind: validation.kind,
    dataUrl,
  };
}

export async function filesToAttachments(files: File[]): Promise<AttachmentPayload[]> {
  const selected = files.slice(0, MAX_ATTACHMENTS);
  const errors = validateAttachmentBatch(files);
  if (errors.length) throw new Error(errors.join('\n'));
  return Promise.all(selected.map(fileToAttachment));
}

/**
 * Partition raw files into request-sized batches. The complete selection is
 * validated against the shared limit before any batch is Base64-encoded.
 */
export function planUploadBatches(files: File[]): File[][] {
  const batches: File[][] = [];
  let batch: File[] = [];
  let bytes = 0;
  for (const file of files) {
    if (batch.length > 0 && bytes + file.size > MAX_UPLOAD_BATCH_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(file);
    bytes += file.size;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

export type UploadProgress = { loaded: number; total: number };

function postAttachmentBatch(
  payload: AttachmentPayload[],
  onProgress?: (progress: UploadProgress) => void,
  signal?: AbortSignal,
): Promise<ProcessedAttachment[]> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/attachments');
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Accept', 'application/json');
    xhr.responseType = 'text';
    const abort = () => xhr.abort();
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    signal?.addEventListener('abort', abort, { once: true });
    const finish = () => signal?.removeEventListener('abort', abort);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress?.({ loaded: event.loaded, total: event.total });
    };
    xhr.onerror = () => {
      finish();
      reject(new Error('The connection dropped while uploading. Check your network and retry.'));
    };
    xhr.ontimeout = () => {
      finish();
      reject(new Error('The attachment upload timed out. Try a smaller file or retry.'));
    };
    xhr.onabort = () => {
      finish();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    xhr.onload = () => {
      finish();
      let parsed: unknown;
      try {
        parsed = JSON.parse(xhr.responseText || '{}');
      } catch {
        reject(new Error('Kavora could not read the attachment response. Please retry.'));
        return;
      }
      const record = parsed as { attachments?: unknown; error?: { message?: unknown } };
      if (xhr.status >= 200 && xhr.status < 300 && Array.isArray(record.attachments)) {
        resolve(record.attachments as ProcessedAttachment[]);
        return;
      }
      const message = typeof record.error?.message === 'string'
        ? record.error.message
        : `Attachment processing failed (HTTP ${xhr.status}).`;
      reject(new Error(message));
    };
    xhr.send(JSON.stringify({ attachments: payload }));
  });
}

/** Upload files in bounded batches, reporting the aggregate upload progress. */
export async function uploadAttachments(
  files: File[],
  options: { onProgress?: (progress: UploadProgress) => void; signal?: AbortSignal } = {},
): Promise<ProcessedAttachment[]> {
  const errors = validateAttachmentBatch(files);
  if (errors.length) throw new Error(errors[0] ?? 'Those files cannot be attached together.');
  const batches = planUploadBatches(files.slice(0, MAX_ATTACHMENTS));
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  const processed: ProcessedAttachment[] = [];
  let completedBytes = 0;
  for (const batch of batches) {
    const raw = await filesToAttachments(batch);
    const batchBytes = batch.reduce((sum, file) => sum + file.size, 0);
    const attachments = await postAttachmentBatch(
      raw,
      (progress) => {
        options.onProgress?.({ loaded: completedBytes + progress.loaded, total: totalBytes });
      },
      options.signal,
    );
    processed.push(...attachments);
    completedBytes += batchBytes;
    options.onProgress?.({ loaded: completedBytes, total: totalBytes });
  }
  return processed;
}

export function publicAttachmentMetadata(attachment: AttachmentPayload): AttachmentMetadata {
  return { ...attachment, dataUrl: undefined, status: 'ready' } as AttachmentMetadata;
}

export function revokeAttachmentPreviews(attachments: AttachmentMetadata[]): void {
  for (const attachment of attachments) {
    if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
  }
}

export const attachmentInputAccept = [
  'image/*',
  ...ACCEPTED_ATTACHMENT_EXTENSIONS.filter((extension) => extension !== '.env.example'),
].join(',');
