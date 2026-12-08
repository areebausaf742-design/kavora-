/**
 * The chat client must attach the verified Supabase bearer token to
 * `POST /api/chat`, and must say so when a stored session could not be turned
 * into one. A silent guest turn is what made "Connected" plugins unusable from
 * chat, so each state is asserted here.
 */
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkspace } from '@/hooks/use-workspace';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

function sseResponse(events: readonly unknown[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

function seedSession(payload: Record<string, unknown>): void {
  localStorage.setItem('sb-testref-auth-token', JSON.stringify(payload));
}

async function sendTurn(fetchMock: ReturnType<typeof vi.fn>) {
  const { result } = renderHook(() => useWorkspace({ transport: 'sse' }));
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(async () => {
    expect(result.current.send('List issues in acme/widget', false)).toBe(true);
  });
  await waitFor(() => expect(result.current.streaming).toBe(false));
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  return { url, headers: new Headers(init.headers) };
}

beforeEach(() => {
  resetRateLimitStore();
  localStorage.clear();
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', '');
  vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', '');
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe('chat request authentication', () => {
  it('sends the stored access token as a bearer header', async () => {
    seedSession({
      access_token: 'verified-access-jwt',
      refresh_token: 'verified-refresh-token',
      expires_at: Math.floor(Date.now() / 1000) + 3_600,
      user: { id: 'user-a', email: 'alice@example.com' },
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => sseResponse([{ type: 'delta', content: 'Done.' }, { type: 'done' }]));
    vi.stubGlobal('fetch', fetchMock);

    const { url, headers } = await sendTurn(fetchMock);

    expect(url).toBe('/api/chat');
    expect(headers.get('Authorization')).toBe('Bearer verified-access-jwt');
    expect(info).toHaveBeenCalledWith('[chat] request auth', { state: 'authenticated' });
  });

  it('sends no Authorization header for a guest turn', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => sseResponse([{ type: 'delta', content: 'Done.' }, { type: 'done' }]));
    vi.stubGlobal('fetch', fetchMock);

    const { headers } = await sendTurn(fetchMock);

    expect(headers.has('Authorization')).toBe(false);
    expect(info).toHaveBeenCalledWith('[chat] request auth', { state: 'guest' });
  });

  it('reports a stored session that cannot be refreshed instead of swallowing it', async () => {
    seedSession({
      access_token: 'expired-access-jwt',
      refresh_token: 'verified-refresh-token',
      expires_at: Math.floor(Date.now() / 1000) - 60,
      user: { id: 'user-a', email: 'alice@example.com' },
    });
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchMock = vi.fn(async () => sseResponse([{ type: 'delta', content: 'Done.' }, { type: 'done' }]));
    vi.stubGlobal('fetch', fetchMock);

    const { headers } = await sendTurn(fetchMock);

    // A stale token is never sent; the turn degrades to a guest turn loudly.
    expect(headers.has('Authorization')).toBe(false);
    expect(info).toHaveBeenCalledWith('[chat] request auth', { state: 'refresh-failed' });
    expect(warn).toHaveBeenCalledWith(
      '[chat] stored session could not be refreshed; connected plugins are unavailable for this turn',
    );
    expect(JSON.stringify([...info.mock.calls, ...warn.mock.calls])).not.toContain('expired-access-jwt');
  });
});
