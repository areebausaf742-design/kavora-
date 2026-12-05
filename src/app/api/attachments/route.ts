import { processAttachments, AttachmentProcessingError } from '@/server/attachments/process';
import { crossOriginRejectionResponse, isSameOriginRequest } from '@/lib/same-origin';
import { chatRateLimiter, getClientKey, rateLimitResponse } from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const ATTACHMENT_REQUEST_MAX_BYTES = 181 * 1024 * 1024;

export async function POST(request: Request): Promise<Response> {
  if (!isSameOriginRequest(request)) return crossOriginRejectionResponse();
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > ATTACHMENT_REQUEST_MAX_BYTES) {
    return Response.json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Combined attachments must be 180 MB or less.' } }, { status: 413 });
  }
  const limit = await chatRateLimiter.checkAsync(getClientKey(request));
  if (!limit.allowed) return rateLimitResponse(limit, 'Too many attachment requests. Please wait and try again.');
  let body: unknown;
  try { body = await request.json(); } catch {
    return Response.json({ error: { code: 'INVALID_JSON', message: 'Request body must contain valid JSON.' } }, { status: 400 });
  }
  try {
    const raw = body && typeof body === 'object' && 'attachments' in body ? (body as { attachments: unknown }).attachments : undefined;
    const attachments = await processAttachments(raw);
    return Response.json({ attachments }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    const safe = error instanceof AttachmentProcessingError ? error : new AttachmentProcessingError('Attachment processing failed.');
    return Response.json({ error: { code: safe.code, message: safe.message } }, { status: safe.code.includes('TOO_LARGE') ? 413 : 400, headers: { 'Cache-Control': 'no-store' } });
  }
}
