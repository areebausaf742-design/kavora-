import { inflateRawSync } from 'node:zlib';
import { isSafeZipEntry } from '@/features/attachments/contracts';

/** Decompressed archive-entry ceiling, separate from the 3 MB upload limit. */
const MAX_ZIP_ENTRY_BYTES = 45 * 1024 * 1024;

/** Bounds that keep a crafted archive from exhausting memory or time. */
export const ZIP_LIMITS = {
  maxEntries: 2_000,
  maxEntryBytes: MAX_ZIP_ENTRY_BYTES,
  maxTotalExpandedBytes: 320 * 1024 * 1024,
  /** Text entries read while summarizing an archive. */
  maxTextEntries: 60,
  maxTextChars: 160_000,
} as const;

export type ZipEntry = {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  method: number;
  localHeaderOffset: number;
  encrypted: boolean;
  isDirectory: boolean;
};

export class ZipFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const EOCD_SIGNATURE = 0x06054b50;
const EOCD64_SIGNATURE = 0x06064b50;
const EOCD64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function findEndOfCentralDirectory(buffer: Buffer): number {
  const minimum = Math.max(0, buffer.length - 66_000);
  for (let offset = buffer.length - 22; offset >= minimum; offset -= 1) {
    if (buffer.readUInt32LE(offset) === EOCD_SIGNATURE) return offset;
  }
  throw new ZipFormatError('The archive has no readable ZIP directory.');
}

function readZip64Directory(buffer: Buffer): { entries: number; offset: number } | null {
  const eocd = findEndOfCentralDirectory(buffer);
  const locator = eocd - 20;
  if (locator < 0 || buffer.readUInt32LE(locator) !== EOCD64_LOCATOR_SIGNATURE) return null;
  const eocd64 = Number(buffer.readBigUInt64LE(locator + 8));
  if (eocd64 < 0 || eocd64 + 56 > buffer.length) return null;
  if (buffer.readUInt32LE(eocd64) !== EOCD64_SIGNATURE) return null;
  return {
    entries: Number(buffer.readBigUInt64LE(eocd64 + 32)),
    offset: Number(buffer.readBigUInt64LE(eocd64 + 48)),
  };
}

function zip64Extra(extra: Buffer, needs: { uncompressed: boolean; compressed: boolean; offset: boolean }): {
  uncompressedSize?: number;
  compressedSize?: number;
  localHeaderOffset?: number;
} {
  const result: { uncompressedSize?: number; compressedSize?: number; localHeaderOffset?: number } = {};
  let cursor = 0;
  while (cursor + 4 <= extra.length) {
    const id = extra.readUInt16LE(cursor);
    const size = extra.readUInt16LE(cursor + 2);
    const start = cursor + 4;
    const end = start + size;
    if (end > extra.length) break;
    if (id === 0x0001) {
      let field = start;
      if (needs.uncompressed && field + 8 <= end) {
        result.uncompressedSize = Number(extra.readBigUInt64LE(field));
        field += 8;
      }
      if (needs.compressed && field + 8 <= end) {
        result.compressedSize = Number(extra.readBigUInt64LE(field));
        field += 8;
      }
      if (needs.offset && field + 8 <= end) result.localHeaderOffset = Number(extra.readBigUInt64LE(field));
      return result;
    }
    cursor = end;
  }
  return result;
}

/** Parse a ZIP central directory without extracting any entry. */
export function readZipDirectory(buffer: Buffer): ZipEntry[] {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== LOCAL_SIGNATURE) {
    if (buffer.length < 22 || !buffer.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))) {
      throw new ZipFormatError('The archive is not a valid ZIP file.');
    }
  }
  const eocd = findEndOfCentralDirectory(buffer);
  let count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || offset === 0xffffffff) {
    const zip64 = readZip64Directory(buffer);
    if (zip64) {
      count = zip64.entries;
      offset = zip64.offset;
    }
  }
  if (count > ZIP_LIMITS.maxEntries) {
    throw new ZipFormatError(`The archive has more than ${ZIP_LIMITS.maxEntries} entries.`);
  }
  const entries: ZipEntry[] = [];
  let totalExpanded = 0;
  let cursor = offset;
  for (let index = 0; index < count; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw new ZipFormatError('The archive directory is truncated.');
    }
    const flags = buffer.readUInt16LE(cursor + 8);
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSizeRaw = buffer.readUInt32LE(cursor + 20);
    const uncompressedSizeRaw = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localHeaderOffsetRaw = buffer.readUInt32LE(cursor + 42);
    const nameEnd = cursor + 46 + nameLength;
    const extraEnd = nameEnd + extraLength;
    if (extraEnd > buffer.length) throw new ZipFormatError('The archive directory is truncated.');
    const name = buffer.subarray(cursor + 46, nameEnd).toString('utf8').replaceAll('\\', '/');
    const needs = {
      uncompressed: uncompressedSizeRaw === 0xffffffff,
      compressed: compressedSizeRaw === 0xffffffff,
      offset: localHeaderOffsetRaw === 0xffffffff,
    };
    const extra = needs.uncompressed || needs.compressed || needs.offset
      ? zip64Extra(buffer.subarray(nameEnd, extraEnd), needs)
      : {};
    const compressedSize = needs.compressed ? (extra.compressedSize ?? 0) : compressedSizeRaw;
    const uncompressedSize = needs.uncompressed ? (extra.uncompressedSize ?? 0) : uncompressedSizeRaw;
    const localHeaderOffset = needs.offset ? (extra.localHeaderOffset ?? 0) : localHeaderOffsetRaw;
    if (!name || name.includes('\u0000')) throw new ZipFormatError('The archive contains an invalid entry name.');
    if (!isSafeZipEntry(name)) throw new ZipFormatError('The archive contains an unsafe path.');
    if (uncompressedSize > ZIP_LIMITS.maxEntryBytes) {
      throw new ZipFormatError('An archive entry is larger than the 45 MB expansion limit.');
    }
    totalExpanded += uncompressedSize;
    if (totalExpanded > ZIP_LIMITS.maxTotalExpandedBytes) {
      throw new ZipFormatError('The archive expands beyond the safe extraction limit.');
    }
    entries.push({
      name,
      compressedSize,
      uncompressedSize,
      method,
      localHeaderOffset,
      encrypted: (flags & 0x1) === 0x1,
      isDirectory: name.endsWith('/'),
    });
    cursor = extraEnd + commentLength;
  }
  return entries;
}

/** Extract one entry, refusing encrypted, oversized, or unsupported members. */
export function readZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  if (entry.encrypted) throw new ZipFormatError(`The archive entry ${entry.name} is encrypted.`);
  if (entry.isDirectory) return Buffer.alloc(0);
  const offset = entry.localHeaderOffset;
  if (offset < 0 || offset + 30 > buffer.length || buffer.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    throw new ZipFormatError('An archive entry header is missing.');
  }
  const nameLength = buffer.readUInt16LE(offset + 26);
  const extraLength = buffer.readUInt16LE(offset + 28);
  const dataStart = offset + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart < 0 || dataEnd > buffer.length) throw new ZipFormatError('An archive entry is truncated.');
  const compressed = buffer.subarray(dataStart, dataEnd);
  if (entry.method === 0) return Buffer.from(compressed);
  if (entry.method !== 8) throw new ZipFormatError(`Unsupported compression method ${entry.method}.`);
  const maxOutputLength = Math.min(
    Math.max(entry.uncompressedSize, 1),
    ZIP_LIMITS.maxEntryBytes,
  );
  return inflateRawSync(compressed, { maxOutputLength });
}
