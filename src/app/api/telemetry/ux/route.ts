import { timingSafeEqual } from 'node:crypto';
import { normalizeUXFrictionBatch } from '@/lib/telemetry/ux-friction';
import { createRateLimiter, getClientKey } from '@/lib/ai/rate-limit';
import { getUXFrictionHotspots, recordUXFrictionEvents } from '@/server/telemetry/ux-friction-store';

export const dynamic = 'force-dynamic';
const limiter = createRateLimiter({ prefix: 'ux-telemetry', limit: 60, windowMs: 60_000 });
const MAX_BYTES = 16_384;

export async function POST(request: Request): Promise<Response> {
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin) return new Response(null, { status: 403 });
  if (!(await limiter.checkAsync(getClientKey(request))).allowed) return new Response(null, { status: 429 });
  if (Number(request.headers.get('content-length')) > MAX_BYTES) return new Response(null, { status: 413 });
  // Stream with a hard limit rather than trusting Content-Length.
  const reader = request.body?.getReader();
  if (!reader) return new Response(null, { status: 400 });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { await reader.cancel(); return new Response(null, { status: 413 }); }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
    const batch = normalizeUXFrictionBatch(JSON.parse(new TextDecoder().decode(bytes)));
    if (!batch || !batch.events.length) return new Response(null, { status: 400 });
    try {
      await recordUXFrictionEvents(batch.events);
    } catch {
      return new Response(null, { status: 503 });
    }
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 400 });
  }
}

export async function GET(request: Request): Promise<Response> {
  const secret = process.env.UX_TELEMETRY_REPORT_TOKEN?.trim();
  const authorization = request.headers.get('authorization') ?? '';
  const supplied = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!secret || Buffer.byteLength(secret) !== Buffer.byteLength(supplied) || !timingSafeEqual(Buffer.from(secret), Buffer.from(supplied))) {
    return new Response(null, { status: 401, headers: { 'Cache-Control': 'no-store' } });
  }
  try {
    return Response.json({ hotspots: await getUXFrictionHotspots() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch {
    return Response.json({ error: 'Telemetry storage unavailable' }, { status: 503, headers: { 'Cache-Control': 'no-store' } });
  }
}
