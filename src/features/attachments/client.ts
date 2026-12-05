'use client';

import {
  MAX_ATTACHMENTS,
  type AttachmentMetadata,
  type AttachmentPayload,
  validateAttachmentBatch,
  validateAttachment,
} from './contracts';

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

export function publicAttachmentMetadata(attachment: AttachmentPayload): AttachmentMetadata {
  return { ...attachment, dataUrl: undefined, status: 'ready' } as AttachmentMetadata;
}

export function revokeAttachmentPreviews(attachments: AttachmentMetadata[]): void {
  for (const attachment of attachments) {
    if (attachment.previewUrl?.startsWith('blob:')) URL.revokeObjectURL(attachment.previewUrl);
  }
}

export const attachmentInputAccept = [
  'image/*', 'application/pdf', '.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip',
  'text/*', '.md,.csv,.json,.xml,.yaml,.yml,.js,.jsx,.ts,.tsx,.py,.java,.go,.rs,.rb,.php,.sql,.sh,.toml,.ini,.log',
].join(',');
