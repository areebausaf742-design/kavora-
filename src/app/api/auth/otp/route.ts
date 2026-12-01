import { z } from 'zod';
import { createRateLimiter, getClientKey, rateLimitResponse, withRateLimitHeaders } from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE_HEADERS = { 'Cache-Control': 'no-store' } as const;

/** 5 OTP sends per 10 minutes per email and per IP. */
const otpEmailLimiter = createRateLimiter({
  prefix: 'auth-otp-email',
  limit: 5,
  windowMs: 10 * 60_000,
});
const otpIpLimiter = createRateLimiter({
  prefix: 'auth-otp-ip',
  limit: 5,
  windowMs: 10 * 60_000,
});

const otpSchema = z.strictObject({
  email: z.string().email().max(254),
});

function supabaseConfig(): { url: string; key: string } | null {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  const key =
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() ||
    '';
  return url && key ? { url, key } : null;
}

/**
 * POST /api/auth/otp — send an email OTP through Supabase Auth.
 * Rate limited to 5 per 10 minutes per email and per IP.
 */
export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    const text = await request.text();
    body = text.trim() ? (JSON.parse(text) as unknown) : null;
  } catch {
    return Response.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Request body must contain valid JSON.' } },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const parsed = otpSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json(
      { error: { code: 'VALIDATION_ERROR', message: 'A valid email is required.' } },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const email = parsed.data.email.trim().toLowerCase();
  const clientIp = getClientKey(request);

  const [emailLimit, ipLimit] = await Promise.all([
    otpEmailLimiter.checkAsync(email),
    otpIpLimiter.checkAsync(clientIp),
  ]);
  const headers = new Headers(NO_STORE_HEADERS);
  withRateLimitHeaders(headers, emailLimit);
  if (!emailLimit.allowed || !ipLimit.allowed) {
    const response = rateLimitResponse(
      !emailLimit.allowed ? emailLimit : ipLimit,
      'Too many sign-in requests. Please try again after the rate-limit window resets.',
    );
    response.headers.set('Cache-Control', 'no-store');
    return response;
  }

  const config = supabaseConfig();
  if (!config) {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Email sign-in is not configured.' } },
      { status: 503, headers },
    );
  }

  try {
    const response = await fetch(`${config.url}/auth/v1/otp`, {
      method: 'POST',
      headers: {
        apikey: config.key,
        Authorization: `Bearer ${config.key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, should_create_user: true }),
      cache: 'no-store',
    });
    if (!response.ok) {
      return Response.json(
        { error: { code: 'AUTH_UNAVAILABLE', message: 'Could not send the sign-in code.' } },
        { status: 502, headers },
      );
    }
    return Response.json({ sent: true }, { headers });
  } catch {
    return Response.json(
      { error: { code: 'AUTH_UNAVAILABLE', message: 'Could not send the sign-in code.' } },
      { status: 502, headers },
    );
  }
}
