export const SUPPORTED_DOCUMENT_TYPES = new Set([
  'application/pdf',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/json',
]);
export const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
export const MAX_MULTIMODAL_FILE_BYTES = 25 * 1024 * 1024;

export type MultimodalAsset = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'document' | 'image' | 'audio';
  extractedText?: string;
};

export function classifyAsset(mimeType: string): MultimodalAsset['kind'] | null {
  if (SUPPORTED_DOCUMENT_TYPES.has(mimeType)) return 'document';
  if (SUPPORTED_IMAGE_TYPES.has(mimeType)) return 'image';
  if (mimeType.startsWith('audio/')) return 'audio';
  return null;
}

export function validateMultimodalFile(file: { name: string; type: string; size: number }) {
  const kind = classifyAsset(file.type);
  if (!kind) return { ok: false as const, error: 'Unsupported file type.' };
  if (file.size <= 0 || file.size > MAX_MULTIMODAL_FILE_BYTES) {
    return { ok: false as const, error: 'Files must be between 1 byte and 25 MB.' };
  }
  return { ok: true as const, kind, name: file.name.slice(0, 255), mimeType: file.type };
}

export function buildFileQuestionContext(assets: MultimodalAsset[], question: string) {
  const context = assets
    .filter((asset) => asset.extractedText?.trim())
    .map((asset) => `File: ${asset.name}\n${asset.extractedText!.trim()}`)
    .join('\n\n');
  return context ? `${context}\n\nQuestion: ${question.trim()}` : question.trim();
}
