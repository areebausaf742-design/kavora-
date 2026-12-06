import sharp, { type Sharp } from 'sharp';
import decodeHeic from 'heic-decode';
import { MAX_PROCESSED_IMAGE_BYTES, MAX_VISION_IMAGE_EDGE } from '@/features/attachments/contracts';

export type NormalizedImage = {
  dataUrl: string;
  width: number;
  height: number;
  originalWidth: number;
  originalHeight: number;
  format: string;
  frames: number;
};

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1']);

export function isHeicBytes(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  if (bytes.subarray(4, 8).toString('latin1') !== 'ftyp') return false;
  return HEIC_BRANDS.has(bytes.subarray(8, 12).toString('latin1').trim());
}

function isProviderImage(bytes: Buffer): boolean {
  if (bytes.length < 12) return false;
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return true;
  if (bytes[0] === 0x89 && bytes.subarray(1, 4).toString('latin1') === 'PNG') return true;
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return true;
  return false;
}

/**
 * Re-encode any supported photo (including iPhone HEIC) into a bounded JPEG
 * that every vision API accepts. Original bytes are never sent to a model.
 */
export async function normalizeImageForVision(bytes: Buffer, mimeType: string): Promise<NormalizedImage> {
  const heic = isHeicBytes(bytes) || /heic|heif/i.test(mimeType);
  let source = bytes;
  let sourceFormat = '';
  let originalWidth = 0;
  let originalHeight = 0;
  let frames = 1;
  try {
    if (heic) {
      const decoded = await decodeHeic({ buffer: bytes });
      originalWidth = decoded.width;
      originalHeight = decoded.height;
      sourceFormat = 'heic';
      source = Buffer.from(decoded.data);
      const cooked = sharp(source, {
        raw: { width: decoded.width, height: decoded.height, channels: 4 },
        limitInputPixels: 120_000_000,
      });
      return await encode(cooked, originalWidth, originalHeight, sourceFormat, frames);
    }
    const pipeline = sharp(bytes, { limitInputPixels: 120_000_000, animated: false, failOn: 'none' });
    const metadata = await pipeline.metadata();
    originalWidth = metadata.width ?? 0;
    originalHeight = metadata.height ?? 0;
    frames = metadata.pages ?? 1;
    sourceFormat = metadata.format ?? 'unknown';
    return await encode(pipeline, originalWidth, originalHeight, sourceFormat, frames);
  } catch (error) {
    // Some HEIF variants cannot be decoded by libheif's bundled codecs. When
    // the original bytes are already a provider-native image and small enough,
    // send those instead of failing the whole turn.
    if (isProviderImage(bytes) && bytes.length <= MAX_PROCESSED_IMAGE_BYTES) {
      const detected = bytes[0] === 0xff
        ? 'image/jpeg'
        : bytes.subarray(1, 4).toString('latin1') === 'PNG'
          ? 'image/png'
          : 'image/webp';
      // Keep the data-URL MIME aligned with the raw bytes. Callers must not
      // assume JPEG here — engine/provider serializers read this header.
      return {
        dataUrl: `data:${detected};base64,${bytes.toString('base64')}`,
        width: originalWidth || 0,
        height: originalHeight || 0,
        originalWidth: originalWidth || 0,
        originalHeight: originalHeight || 0,
        format: detected.slice('image/'.length),
        frames,
      };
    }
    throw error;
  }
}

async function encode(
  pipeline: Sharp,
  originalWidth: number,
  originalHeight: number,
  sourceFormat: string,
  frames: number,
): Promise<NormalizedImage> {
  const attempts = [
    { edge: MAX_VISION_IMAGE_EDGE, quality: 90 },
    { edge: MAX_VISION_IMAGE_EDGE, quality: 82 },
    { edge: 1280, quality: 82 },
    { edge: 1024, quality: 78 },
    { edge: 768, quality: 72 },
  ];
  let last: Buffer | null = null;
  let lastWidth = 0;
  let lastHeight = 0;
  for (const attempt of attempts) {
    const { data, info } = await pipeline
      .clone()
      .rotate()
      .resize({ width: attempt.edge, height: attempt.edge, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: attempt.quality, chromaSubsampling: '4:4:4', mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
    last = data;
    lastWidth = info.width;
    lastHeight = info.height;
    if (data.length <= MAX_PROCESSED_IMAGE_BYTES) break;
  }
  if (!last) throw new Error('The image could not be encoded.');
  return {
    dataUrl: `data:image/jpeg;base64,${last.toString('base64')}`,
    width: lastWidth,
    height: lastHeight,
    originalWidth,
    originalHeight,
    format: sourceFormat || 'jpeg',
    frames,
  };
}

/** Re-check a prepared image from the chat boundary (decode headers only). */
export async function inspectPreparedImage(dataUrl: string): Promise<{ width: number; height: number; format: string }> {
  const comma = dataUrl.indexOf(',');
  if (comma === -1) throw new Error('Image data is malformed.');
  const bytes = Buffer.from(dataUrl.slice(comma + 1), 'base64');
  const metadata = await sharp(bytes, { limitInputPixels: 80_000_000 }).metadata();
  if (!metadata.width || !metadata.height) throw new Error('Image data is incomplete.');
  if (metadata.width * metadata.height > 80_000_000) throw new Error('Image dimensions exceed the safe limit.');
  return { width: metadata.width, height: metadata.height, format: metadata.format ?? 'unknown' };
}

