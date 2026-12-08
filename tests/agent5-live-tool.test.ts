import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as liveToolPost } from '@/app/api/live-tool/route';
import { createLiveVoiceSession, type LiveSocketLike } from '@/features/voice/live-session';
import {
  LIVE_TOOL_MAX_BODY_BYTES,
  LIVE_TOOL_RATE_LIMIT,
  resetLiveToolRateLimiter,
} from '@/server/live/rate-limits';

const TAVILY_ENDPOINT = 'https://api.tavily.com/search';
const TAVILY_KEY = 'tvly-agent5-key';
const TOKEN = 'auth_tokens/agent5-round-trip';

const TAVILY_RESULTS = {
  query: 'solar cycle 25',
  results: [
    {
      title: 'Solar cycle 25 peaks',
      url: 'https://www.nasa.gov/solar-cycle-25',
      content: 'Sunspot activity reached its predicted maximum in 2025.',
    },
    {
      title: 'NOAA space weather outlook',
      url: 'https://www.swpc.noaa.gov/outlook',
      content: 'Monthly outlook for geomagnetic activity.',
    },
  ],
};

class FakeSocket implements LiveSocketLike {
  readonly sent: string[] = [];
  closed = false;
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
  }

  open(): void {
    this.onopen?.({});
  }

  emit(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  frames(): Record<string, unknown>[] {
    return this.sent.map((frame) => JSON.parse(frame) as Record<string, unknown>);
  }
}

function toolRequest(
  body: unknown,
  options: { clientKey?: string; headers?: Record<string, string> } = {},
): Request {
  return new Request('http://localhost/api/live-tool', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': options.clientKey ?? 'agent5-tool-client',
      ...options.headers,
    },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

/** Route `fetch` by URL so tests can assert exactly what each upstream saw. */
function stubFetch(handlers: { tavily?: () => Response } = {}): {
  fetchMock: ReturnType<typeof vi.fn>;
  toolCalls: RequestInit[];
} {
  const toolCalls: RequestInit[] = [];
  const fetchMock = vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/api/live-tool')) {
      toolCalls.push(init ?? {});
      return liveToolPost(new Request('http://localhost/api/live-tool', init));
    }
    if (url.startsWith(TAVILY_ENDPOINT)) {
      return handlers.tavily ? handlers.tavily() : Response.json(TAVILY_RESULTS, { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, toolCalls };
}

const silentAudio = {
  start: vi.fn(async () => {}),
  stop: vi.fn(),
  play: vi.fn(),
  flush: vi.fn(),
  isCapturing: () => false,
};

async function settle(): Promise<void> {
  for (let tick = 0; tick < 12; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

beforeEach(() => {
  resetLiveToolRateLimiter();
  vi.stubEnv('TAVILY_SEARCH_API_KEY', TAVILY_KEY);
  silentAudio.start.mockClear();
  silentAudio.stop.mockClear();
});

afterEach(() => {
  resetLiveToolRateLimiter();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('POST /api/live-tool', () => {
  it('runs the shared search handler and returns a compact grounded result', async () => {
    const { fetchMock } = stubFetch();

    const response = await liveToolPost(
      toolRequest({ name: 'web_search', args: { query: 'solar cycle 25' } }),
    );
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      ok: boolean;
      tool: string;
      query: string;
      summary: string;
      sources: { title: string; url: string; snippet: string }[];
    };
    expect(payload.ok).toBe(true);
    expect(payload.tool).toBe('web_search');
    expect(payload.query).toBe('solar cycle 25');
    expect(payload.sources.length).toBeGreaterThan(0);
    expect(payload.summary).toContain(payload.sources[0]!.title);
    expect(payload.summary).toContain(payload.sources[0]!.url);
    expect(payload.summary).not.toMatch(/\[\d+\]/);

    const tavilyCall = fetchMock.mock.calls.find(([url]) => String(url).startsWith(TAVILY_ENDPOINT));
    expect(tavilyCall).toBeTruthy();
    expect(JSON.stringify((tavilyCall![1] as RequestInit).headers)).toContain(TAVILY_KEY);
  });

  it('returns a clean empty result when the search provider fails', async () => {
    stubFetch({ tavily: () => new Response('{"error":"provider exploded"}', { status: 500 }) });

    const response = await liveToolPost(
      toolRequest({ name: 'web_search', args: { query: 'anything' } }, { clientKey: 'fail' }),
    );
    expect(response.status).toBe(200);

    const raw = await response.text();
    expect(raw).not.toContain('provider exploded');
    const payload = JSON.parse(raw) as { ok: boolean; sources: unknown[]; summary: string };
    expect(payload.ok).toBe(false);
    expect(payload.sources).toEqual([]);
    expect(payload.summary).toBe('');
  });

  it('caps the body and rejects malformed tool requests', async () => {
    stubFetch();

    const oversized = await liveToolPost(
      toolRequest(JSON.stringify({ query: 'x'.repeat(LIVE_TOOL_MAX_BODY_BYTES + 64) }), {
        clientKey: 'oversized',
      }),
    );
    expect(oversized.status).toBe(413);

    const unknownTool = await liveToolPost(
      toolRequest({ name: 'run_shell', args: { query: 'ls' } }, { clientKey: 'unknown' }),
    );
    expect(unknownTool.status).toBe(400);
    expect(((await unknownTool.json()) as { error: { code: string } }).error.code).toBe(
      'UNKNOWN_TOOL',
    );

    const missingQuery = await liveToolPost(
      toolRequest({ name: 'web_search', args: {} }, { clientKey: 'missing' }),
    );
    expect(missingQuery.status).toBe(400);
  });

  it('answers 429 once the per-client search budget is exhausted', async () => {
    stubFetch();

    for (let attempt = 0; attempt < LIVE_TOOL_RATE_LIMIT; attempt += 1) {
      const response = await liveToolPost(
        toolRequest({ query: `query ${attempt}` }, { clientKey: 'chatty' }),
      );
      expect(response.status).toBe(200);
    }

    const limited = await liveToolPost(
      toolRequest({ query: 'one too many' }, { clientKey: 'chatty' }),
    );
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
  });
});

describe('voice tool-call round trip', () => {
  it('forwards toolCall to /api/live-tool and replies with sendToolResponse', async () => {
    const { fetchMock } = stubFetch();
    const socket = new FakeSocket('wss://example.test/live');

    const transcripts: string[] = [];
    const session = createLiveVoiceSession({
      fetchToken: async () => ({
        token: TOKEN,
        model: 'gemini-3.8-live',
        websocketUrl: `wss://example.test/live?access_token=${encodeURIComponent(TOKEN)}`,
      }),
      createSocket: () => socket,
      audio: silentAudio,
      onTranscript: (transcript) => transcripts.push(transcript.text),
    });

    await session.start();
    socket.open();
    await settle();

    expect(socket.frames()[0]).toMatchObject({ setup: { model: 'models/gemini-3.8-live' } });

    socket.emit({
      toolCall: {
        functionCalls: [{ id: 'call-1', name: 'web_search', args: { query: 'solar cycle 25' } }],
      },
    });
    await settle();

    // 1. The browser called the server tool route with the model's arguments.
    const toolRequestInit = fetchMock.mock.calls.find(([url]) =>
      String(url).endsWith('/api/live-tool'),
    );
    expect(toolRequestInit).toBeTruthy();
    expect(JSON.parse(String((toolRequestInit![1] as RequestInit).body))).toEqual({
      name: 'web_search',
      args: { query: 'solar cycle 25' },
    });

    // 2. The session answered with sendToolResponse carrying real sources.
    const toolResponseFrame = socket.frames().find((frame) => 'toolResponse' in frame) as
      | {
          toolResponse: {
            functionResponses: {
              id: string;
              name: string;
              response: { ok: boolean; sources: { url: string }[] };
            }[];
          };
        }
      | undefined;
    expect(toolResponseFrame).toBeTruthy();
    const [functionResponse] = toolResponseFrame!.toolResponse.functionResponses;
    expect(functionResponse!.id).toBe('call-1');
    expect(functionResponse!.name).toBe('web_search');
    expect(functionResponse!.response.ok).toBe(true);
    expect(functionResponse!.response.sources[0]!.url).toContain('nasa.gov');

    session.stop();
    expect(socket.closed).toBe(true);
  });

  it('still answers the model with an empty result when the tool fails, and reports the failure', async () => {
    stubFetch({ tavily: () => new Response('{}', { status: 500 }) });
    const socket = new FakeSocket('wss://example.test/live');
    const failures: string[] = [];

    const session = createLiveVoiceSession({
      fetchToken: async () => ({ token: TOKEN, model: 'gemini-3.8-live' }),
      createSocket: () => socket,
      audio: silentAudio,
      onFailure: (code) => failures.push(code),
    });

    await session.start();
    socket.open();
    await settle();

    socket.emit({
      toolCall: { functionCalls: [{ id: 'call-2', name: 'web_search', args: { query: 'nope' } }] },
    });
    await settle();

    const toolResponseFrame = socket.frames().find((frame) => 'toolResponse' in frame) as
      | { toolResponse: { functionResponses: { response: { ok: boolean; sources: unknown[] } }[] } }
      | undefined;
    expect(toolResponseFrame).toBeTruthy();
    expect(toolResponseFrame!.toolResponse.functionResponses[0]!.response.ok).toBe(false);
    expect(toolResponseFrame!.toolResponse.functionResponses[0]!.response.sources).toEqual([]);
    expect(failures).toEqual(['tool_failed']);

    session.stop();
  });
});
