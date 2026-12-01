/**
 * Bounded image attachments for chat. Bytes must reach a vision model —
 * filenames or text placeholders are never a substitute for the payload.
 */

export const IMAGE_MIME_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export type ImageMime = (typeof IMAGE_MIME_TYPES)[number];

export const MAX_IMAGES_PER_MESSAGE = 3;
/** Combined decoded image bytes after compression (not base64 length). */
export const MAX_COMBINED_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_SINGLE_IMAGE_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_EDGE_PX = 2048;
export const MAX_BASE64_CHARS = Math.ceil((MAX_COMBINED_IMAGE_BYTES * 4) / 3) + 8;

export type ChatImagePart = {
  mime: ImageMime;
  /** Raw base64 (no data:-prefix). */
  data: string;
  name?: string;
};

export function isImageMime(value: unknown): value is ImageMime {
  return value === 'image/png' || value === 'image/jpeg' || value === 'image/webp';
}

export function normalizeImageMime(value: unknown): ImageMime | undefined {
  if (typeof value !== 'string') return undefined;
  const lower = value.trim().toLowerCase();
  if (lower === 'image/jpg') return 'image/jpeg';
  return isImageMime(lower) ? lower : undefined;
}

function base64ByteLength(data: string): number {
  const trimmed = data.replace(/\s+/g, '');
  const padding = trimmed.endsWith('==') ? 2 : trimmed.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((trimmed.length * 3) / 4) - padding);
}

export function imagePartBytes(part: ChatImagePart): number {
  return base64ByteLength(part.data);
}

export function combinedImageBytes(parts: readonly ChatImagePart[]): number {
  return parts.reduce((sum, part) => sum + imagePartBytes(part), 0);
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

export function isBase64Payload(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_BASE64_CHARS &&
    BASE64_RE.test(value)
  );
}

function decodePrefix(data: string, bytes = 16): Uint8Array | null {
  try {
    const slice = data.slice(0, 24);
    const binary =
      typeof atob === 'function' ? atob(slice) : Buffer.from(slice, 'base64').toString('binary');
    const out = new Uint8Array(Math.min(bytes, binary.length));
    for (let i = 0; i < out.length; i += 1) out[i] = binary.charCodeAt(i) & 0xff;
    return out;
  } catch {
    return null;
  }
}

export function imageMagicMatches(mime: ImageMime, data: string): boolean {
  const bytes = decodePrefix(data, 16);
  if (!bytes || bytes.length < 4) return false;
  if (mime === 'image/png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mime === 'image/jpeg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  // RIFF....WEBP
  return (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes.length >= 12 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  );
}

export function parseChatImages(
  raw: unknown,
): { ok: true; images: ChatImagePart[] } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true, images: [] };
  if (!Array.isArray(raw)) return { ok: false, message: 'images must be an array.' };
  if (raw.length > MAX_IMAGES_PER_MESSAGE) {
    return { ok: false, message: `At most ${MAX_IMAGES_PER_MESSAGE} images can be attached.` };
  }
  const images: ChatImagePart[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      return { ok: false, message: 'Each image must be an object.' };
    }
    const record = item as Record<string, unknown>;
    const mime = normalizeImageMime(record.mime ?? record.mimeType);
    const data = record.data;
    if (!mime)
      return {
        ok: false,
        message: 'Image MIME type must be image/png, image/jpeg, or image/webp.',
      };
    if (!isBase64Payload(data)) return { ok: false, message: 'Image data must be base64.' };
    if (imagePartBytes({ mime, data }) > MAX_SINGLE_IMAGE_BYTES) {
      return { ok: false, message: 'An image exceeds the 4 MB limit.' };
    }
    if (!imageMagicMatches(mime, data)) {
      return { ok: false, message: 'Image bytes do not match the declared MIME type.' };
    }
    const name = typeof record.name === 'string' ? record.name.slice(0, 200) : undefined;
    images.push({ mime, data, name });
  }
  if (combinedImageBytes(images) > MAX_COMBINED_IMAGE_BYTES) {
    return { ok: false, message: 'Combined image payload exceeds 4 MB.' };
  }
  return { ok: true, images };
}

export function dataUrlFor(part: ChatImagePart): string {
  return `data:${part.mime};base64,${part.data}`;
}

export function stripDataUrl(dataUrl: string): ChatImagePart | null {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(
    dataUrl.trim(),
  );
  if (!match) return null;
  const mime = normalizeImageMime(match[1]);
  if (!mime || !isBase64Payload(match[2])) return null;
  return { mime, data: match[2] };
}

export type WorkspaceImageAttachment = {
  id: string;
  name: string;
  kind: 'image';
  mime: ImageMime;
  /** Session payload used to reach the model. Omitted from durable storage when huge. */
  data?: string;
  previewUrl?: string;
};

export type WorkspaceTextAttachment = {
  id: string;
  name: string;
  kind: 'text';
  text: string;
};

export type WorkspaceAttachment = WorkspaceImageAttachment | WorkspaceTextAttachment;

export function persistableAttachments(
  attachments: readonly WorkspaceAttachment[] | undefined,
): WorkspaceAttachment[] | undefined {
  if (!attachments?.length) return undefined;
  return attachments.map((item) => {
    if (item.kind !== 'image') return item;
    const preview =
      item.previewUrl && item.previewUrl.length <= 24_000 ? item.previewUrl : undefined;
    return { id: item.id, name: item.name, kind: 'image', mime: item.mime, previewUrl: preview };
  });
}

export function imagesFromAttachments(
  attachments:
    | readonly {
        kind?: string;
        mime?: string;
        data?: string;
        previewUrl?: string;
        name?: string;
      }[]
    | undefined,
): ChatImagePart[] {
  if (!attachments) return [];
  const images: ChatImagePart[] = [];
  for (const item of attachments) {
    if (item.kind !== 'image') continue;
    const mime = item.mime && isImageMime(item.mime) ? item.mime : undefined;
    if (item.data && isBase64Payload(item.data) && mime) {
      images.push({ mime, data: item.data, name: item.name });
      continue;
    }
    if (item.previewUrl) {
      const parsed = stripDataUrl(item.previewUrl);
      if (parsed) images.push({ ...parsed, name: item.name });
    }
  }
  return images;
}
