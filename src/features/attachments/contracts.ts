export const MAX_ATTACHMENT_BYTES = 45 * 1024 * 1024;
export const MAX_ATTACHMENTS = 12;
export const MAX_TOTAL_ATTACHMENT_BYTES = 180 * 1024 * 1024;

export const ACCEPTED_ATTACHMENT_EXTENSIONS = [
  '.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif', '.pdf', '.doc', '.docx',
  '.xls', '.xlsx', '.ppt', '.pptx', '.zip', '.txt', '.md', '.markdown', '.csv', '.json',
  '.xml', '.yaml', '.yml', '.html', '.css', '.js', '.jsx', '.ts', '.tsx', '.py', '.java',
  '.go', '.rs', '.rb', '.php', '.sql', '.sh', '.toml', '.ini', '.log',
] as const;

const EXTENSIONS = new Set<string>(ACCEPTED_ATTACHMENT_EXTENSIONS);
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.heic', '.heif']);
const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.csv', '.json', '.xml', '.yaml', '.yml', '.html', '.css',
  '.js', '.jsx', '.ts', '.tsx', '.py', '.java', '.go', '.rs', '.rb', '.php', '.sql', '.sh',
  '.toml', '.ini', '.log',
]);

export type AttachmentKind = 'image' | 'pdf' | 'document' | 'spreadsheet' | 'presentation' | 'archive' | 'text';
export type AttachmentStatus = 'queued' | 'reading' | 'ready' | 'uploading' | 'processing' | 'error';

export type AttachmentMetadata = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: AttachmentKind;
  status: AttachmentStatus;
  previewUrl?: string;
  error?: string;
};

export type AttachmentPayload = Omit<AttachmentMetadata, 'status' | 'previewUrl' | 'error'> & {
  dataUrl: string;
};

export type ProcessedAttachment = Omit<AttachmentPayload, 'dataUrl'> & {
  sha256: string;
  content?: string;
  imageDataUrl?: string;
  provenance: Array<{ label: string; index?: number }>;
};

export function extensionOf(name: string): string {
  const clean = name.replaceAll('\\', '/').split('/').at(-1)?.trim() ?? '';
  const index = clean.lastIndexOf('.');
  return index > 0 ? clean.slice(index).toLowerCase() : '';
}

export function sanitizeAttachmentName(name: string): string {
  const clean = name.replaceAll('\\', '/').split('/').at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim() || 'attachment';
  return clean.slice(0, 180);
}

export function attachmentKind(name: string, mimeType = ''): AttachmentKind | null {
  const extension = extensionOf(name);
  if (!EXTENSIONS.has(extension)) return null;
  if (IMAGE_EXTENSIONS.has(extension) && (!mimeType || mimeType.startsWith('image/'))) return 'image';
  if (extension === '.pdf' && (!mimeType || mimeType === 'application/pdf')) return 'pdf';
  if (extension === '.zip') return 'archive';
  if (['.ppt', '.pptx'].includes(extension)) return 'presentation';
  if (['.xls', '.xlsx'].includes(extension)) return 'spreadsheet';
  if (['.doc', '.docx'].includes(extension)) return 'document';
  if (TEXT_EXTENSIONS.has(extension)) return 'text';
  return null;
}

export function validateAttachment(input: { name: string; size: number; type?: string }): { ok: true; kind: AttachmentKind; name: string } | { ok: false; message: string } {
  const name = sanitizeAttachmentName(input.name);
  if (!Number.isSafeInteger(input.size) || input.size < 0) return { ok: false, message: 'The file size is invalid.' };
  if (input.size > MAX_ATTACHMENT_BYTES) return { ok: false, message: `${name} is larger than the 45 MB per-file limit.` };
  const kind = attachmentKind(name, input.type ?? '');
  if (!kind) return { ok: false, message: `${name} is not a supported image, PDF, document, presentation, spreadsheet, text, code, or ZIP file.` };
  return { ok: true, kind, name };
}

export function validateAttachmentBatch(files: Array<{ name: string; size: number; type?: string }>): string[] {
  const errors: string[] = [];
  if (files.length > MAX_ATTACHMENTS) errors.push(`Attach up to ${MAX_ATTACHMENTS} files at once.`);
  const total = files.reduce((sum, file) => sum + Math.max(0, file.size), 0);
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) errors.push('The combined attachment size must be 180 MB or less.');
  for (const file of files.slice(0, MAX_ATTACHMENTS)) {
    const result = validateAttachment(file);
    if (!result.ok) errors.push(result.message);
  }
  return errors;
}

export function isSafeZipEntry(path: string): boolean {
  const normalized = path.replaceAll('\\', '/');
  return !normalized.startsWith('/') && !normalized.split('/').some((part) => part === '..') && !/^[a-z]:\//i.test(normalized);
}
