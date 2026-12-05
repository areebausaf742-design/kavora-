import { createHash } from 'node:crypto';
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES, MAX_TOTAL_ATTACHMENT_BYTES, validateAttachment } from '@/features/attachments/contracts';
import { extractFile } from '@/server/attachments/extract';
import { crossOriginRejectionResponse, isSameOriginRequest } from '@/lib/same-origin';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function error(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status, headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) return crossOriginRejectionResponse();
  const declared = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(declared) && declared > MAX_TOTAL_ATTACHMENT_BYTES + 1024 * 1024) return error(413, 'PAYLOAD_TOO_LARGE', 'Combined files must be 180 MB or less.');
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('multipart/form-data')) return error(415, 'UNSUPPORTED_MEDIA_TYPE', 'Upload files as multipart/form-data.');
  let form: FormData;
  try { form = await request.formData(); } catch { return error(400, 'MALFORMED_MULTIPART', 'The upload body is malformed.'); }
  const files = form.getAll('files').filter((value): value is File => value instanceof File);
  if (!files.length) return error(400, 'FILES_REQUIRED', 'Choose at least one file.');
  if (files.length > MAX_ATTACHMENTS) return error(400, 'TOO_MANY_FILES', `Attach no more than ${MAX_ATTACHMENTS} files.`);
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > MAX_TOTAL_ATTACHMENT_BYTES) return error(413, 'PAYLOAD_TOO_LARGE', 'Combined files must be 180 MB or less.');
  const results = [];
  for (const file of files) {
    const validation = validateAttachment(file);
    if (!validation.ok) return error(file.size > MAX_ATTACHMENT_BYTES ? 413 : 415, 'INVALID_FILE', validation.message);
    try {
      const bytes = Buffer.from(await file.arrayBuffer());
      const extracted = extractFile(validation.name, validation.kind, bytes);
      results.push({ id: crypto.randomUUID(), name: validation.name, mimeType: file.type || 'application/octet-stream', size: file.size, kind: validation.kind, sha256: createHash('sha256').update(bytes).digest('hex'), ...extracted, originalDataUrl: validation.kind === 'image' || (validation.kind === 'pdf' && extracted.scanned) ? `data:${file.type};base64,${bytes.toString('base64')}` : undefined });
    } catch (cause) { return error(422, 'UNREADABLE_FILE', `${validation.name}: ${cause instanceof Error ? cause.message : 'The file could not be read.'}`); }
  }
  return Response.json({ attachments: results }, { headers: { 'Cache-Control': 'no-store' } });
}
