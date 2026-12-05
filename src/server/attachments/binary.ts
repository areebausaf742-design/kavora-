import { inflateRawSync } from 'node:zlib';

export const MAX_ARCHIVE_ENTRIES = 500;
export const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 180 * 1024 * 1024;
export const MAX_COMPRESSION_RATIO = 100;

export type ZipEntry = { name: string; bytes: Buffer; compressedSize: number; uncompressedSize: number };

export class UnsafeArchiveError extends Error {
  constructor(message: string) { super(message); this.name = 'UnsafeArchiveError'; }
}

function safeName(name: string): boolean {
  const value = name.replaceAll('\\', '/');
  return Boolean(value) && !value.startsWith('/') && !/^[a-z]:\//i.test(value) && !value.split('/').includes('..') && !value.includes('\u0000');
}

/** Bounded ZIP reader. It never writes to disk and supports stored/deflated entries only. */
export function readZip(input: Buffer): ZipEntry[] {
  const entries: ZipEntry[] = [];
  let offset = 0;
  let expanded = 0;
  while (offset + 30 <= input.length) {
    const signature = input.readUInt32LE(offset);
    if (signature === 0x02014b50 || signature === 0x06054b50) break;
    if (signature !== 0x04034b50) throw new UnsafeArchiveError('The ZIP archive is malformed.');
    const flags = input.readUInt16LE(offset + 6);
    const method = input.readUInt16LE(offset + 8);
    const compressedSize = input.readUInt32LE(offset + 18);
    const uncompressedSize = input.readUInt32LE(offset + 22);
    const nameLength = input.readUInt16LE(offset + 26);
    const extraLength = input.readUInt16LE(offset + 28);
    if ((flags & 0x1) !== 0) throw new UnsafeArchiveError('Encrypted ZIP entries are not supported.');
    if ((flags & 0x8) !== 0) throw new UnsafeArchiveError('Streaming ZIP entries with data descriptors are not supported.');
    if (method !== 0 && method !== 8) throw new UnsafeArchiveError('The ZIP uses an unsupported compression method.');
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLength + extraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > input.length) throw new UnsafeArchiveError('The ZIP archive is truncated.');
    const name = input.subarray(nameStart, nameStart + nameLength).toString('utf8');
    if (!safeName(name)) throw new UnsafeArchiveError(`Unsafe ZIP path: ${name || '(empty)'}.`);
    if (++expanded > Number.MAX_SAFE_INTEGER || entries.length >= MAX_ARCHIVE_ENTRIES) throw new UnsafeArchiveError(`ZIP archives may contain at most ${MAX_ARCHIVE_ENTRIES} entries.`);
    if (name.endsWith('/')) { offset = dataEnd; continue; }
    if (uncompressedSize > 0 && compressedSize > 0 && uncompressedSize / compressedSize > MAX_COMPRESSION_RATIO) throw new UnsafeArchiveError(`ZIP entry ${name} exceeds the compression-ratio limit.`);
    const compressed = input.subarray(dataStart, dataEnd);
    let bytes: Buffer;
    try { bytes = method === 0 ? Buffer.from(compressed) : inflateRawSync(compressed, { maxOutputLength: Math.min(uncompressedSize + 1, MAX_ARCHIVE_UNCOMPRESSED_BYTES + 1) }); }
    catch { throw new UnsafeArchiveError(`ZIP entry ${name} could not be decompressed safely.`); }
    if (bytes.length !== uncompressedSize) throw new UnsafeArchiveError(`ZIP entry ${name} has an invalid expanded size.`);
    expanded += bytes.length;
    if (expanded > MAX_ARCHIVE_UNCOMPRESSED_BYTES) throw new UnsafeArchiveError('The ZIP expands beyond the 180 MB safety limit.');
    entries.push({ name, bytes, compressedSize, uncompressedSize });
    offset = dataEnd;
  }
  if (!entries.length) throw new UnsafeArchiveError('The ZIP archive contains no readable files.');
  return entries;
}

export function xmlText(xml: string): string {
  return xml
    .replace(/<a:br\s*\/>/g, '\n')
    .replace(/<w:tab\s*\/>/g, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
}
