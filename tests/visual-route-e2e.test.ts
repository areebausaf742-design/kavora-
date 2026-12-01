import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/chat/route';
import {
  clearVisualCache,
  detectVisualIntent,
  isVisualEnhancementEnabled,
  prepareVisualContext,
  withGuaranteedVisualStream,
  type ResolvedVisual,
} from '@/lib/ai/answer-enhancer';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';
import { resetBuiltInLiveModelCache } from '@/lib/ai/provider-client';

const WIKI = 'https://en.wikipedia.org/api/rest_v1/page/summary/';

/** Live-catalogue response for the built-in lane's server-side model discovery. */
const MODEL_CATALOGUE = {
  object: 'list',
  data: [
    {
      id: 'openai/gpt-5.4-nano',
      object: 'model',
      category: 'text',
      output_modalities: ['text'],
      supported_endpoints: ['/v1/chat/completions'],
      supported_parameters: ['stream'],
      paid_only: false,
    },
  ],
};
const JUPITER_IMAGE =
  'https://upload.wikimedia.org/wikipedia/commons/2/2b/Jupiter_and_its_shrunken_Great_Red_Spot.jpg';

const JUPITER_PAYLOAD = {
  type: 'standard',
  title: 'Jupiter',
  description: 'Fifth planet from the Sun',
  extract:
    'Jupiter is the fifth planet from the Sun and the largest in the Solar System.',
  originalimage: { source: JUPITER_IMAGE, width: 1200, height: 1200 },
  thumbnail: {
    source: 'https://upload.wikimedia.org/wikipedia/commons/thumb/2/2b/Jupiter_and_its_shrunken_Great_Red_Spot.jpg/330px-Jupiter.jpg',
    width: 330,
  },
  content_urls: { desktop: { page: 'https://en.wikipedia.org/wiki/Jupiter' } },
};

const VISUAL: ResolvedVisual = {
  topic: 'Jupiter',
  title: 'Jupiter',
  description: 'Fifth planet from the Sun',
  extract: 'Jupiter is the fifth planet from the Sun.',
  pageUrl: 'https://en.wikipedia.org/wiki/Jupiter',
  imageUrl: JUPITER_IMAGE,
  provider: 'wikipedia-rest',
  retrievedAt: '2026-01-01T00:00:00.000Z',
  cached: false,
  latencyMs: 0,
};

function chatRequest(
  body: unknown,
  clientKey = 'visual-e2e-client',
  extras: Record<string, string> = {},
): Request {
  return new Request('http://localhost/api/chat', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': clientKey,
      ...extras,
    },
    body: JSON.stringify(body),
  });
}

function readEvents(raw: string) {
  return raw
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)));
}

function answerText(events: { type: string; content?: string }[]) {
  return events
    .filter((event) => event.type === 'delta')
    .map((event) => event.content ?? '')
    .join('');
}

function isWikipediaCall(input: Parameters<typeof fetch>[0]) {
  return String(input).startsWith(WIKI);
}

function sseProviderAnswer(text: string): Response {
  const frames = text
    .split(/(?<=\.)\s+/)
    .filter(Boolean)
    .map(
      (part) =>
        `data: ${JSON.stringify({ choices: [{ delta: { content: part } }] })}\n\n`,
    );
  return new Response(`${frames.join('')}data: [DONE]\n\n`, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  });
}

function routeFetch(handlers: { wikipedia?: () => Response; provider?: () => Response }) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url.startsWith(WIKI)) return handlers.wikipedia?.() ?? Response.json(JUPITER_PAYLOAD);
    // Built-in lane model discovery (`GET /v1/models`) on the current Pollinations API.
    if (url.includes('/v1/models')) return Response.json(MODEL_CATALOGUE);
    return handlers.provider?.() ?? new Response('unexpected upstream', { status: 500 });
  });
}

/** Build a ReadableStream of SSE `data:` frames, like the engine emits. */
function streamOf(frames: unknown[]) {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(frame)}\n\n`));
      }
      controller.close();
    },
  });
}

async function collect(stream: ReadableStream<Uint8Array>) {
  const raw = await new Response(stream).text();
  return readEvents(raw);
}

describe('visual route wiring (E2E)', () => {
  beforeEach(() => {
    clearVisualCache();
    resetRateLimitStore();
    resetBuiltInLiveModelCache();
    vi.stubEnv('OPENAI_API_KEY', '');
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('GEMINI_API_KEY', '');
    vi.stubEnv('GROQ_API_KEY', '');
    vi.stubEnv('OPENROUTER_API_KEY', '');
    vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'on');
    vi.stubEnv('KAVORA_VISUALS', 'on');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /* ------------------------------------------------------------------ */
  /* Gating                                                             */
  /* ------------------------------------------------------------------ */

  it('visual enhancement is on by default and detects Jupiter', () => {
    expect(isVisualEnhancementEnabled()).toBe(true);
    expect(detectVisualIntent('What is Jupiter?')).toEqual({
      topic: 'Jupiter',
      confidence: 'high',
    });
    expect(detectVisualIntent('fix this TypeScript syntax error')).toBeNull();
  });

  /* ------------------------------------------------------------------ */
  /* Stream wrapper with a Promise visual (the shape the route passes)  */
  /* ------------------------------------------------------------------ */

  describe('withGuaranteedVisualStream (Promise visual)', () => {
    it('prepends the photo before the answer opens and preserves done', async () => {
      const resolved = Promise.resolve(VISUAL);
      const events = await collect(
        withGuaranteedVisualStream(
          streamOf([
            { type: 'delta', content: 'Jupiter is' },
            { type: 'delta', content: ' the largest planet.' },
            { type: 'meta', usage: { mode: 'synthesizer' } },
            { type: 'done' },
          ]),
          resolved,
        ),
      );
      const text = answerText(events);
      expect(text).toContain(`![Jupiter — Verified Photo](${JUPITER_IMAGE})`);
      expect(text.indexOf('![')).toBe(0);
      expect(text).toContain('Jupiter is the largest planet.');
      expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    });

    it('forwards a visual turn that produced no answer text untouched (done preserved)', async () => {
      const resolved = Promise.resolve(VISUAL);
      const events = await collect(
        withGuaranteedVisualStream(
          streamOf([
            { type: 'meta', usage: { mode: 'live' } },
            { type: 'done' },
          ]),
          resolved,
        ),
      );
      expect(events.some((event) => event.type === 'delta')).toBe(false);
      expect(events.filter((event) => event.type === 'done')).toHaveLength(1);
    });

    it('is a no-op without a visual', async () => {
      const source = streamOf([{ type: 'delta', content: 'Plain.' }, { type: 'done' }]);
      expect(withGuaranteedVisualStream(source, null)).toBe(source);
    });
  });

  /* ------------------------------------------------------------------ */
  /* Route wiring                                                       */
  /* ------------------------------------------------------------------ */

  it('visual turn engages the verified-photo lane (Wikipedia lookup runs concurrently)', async () => {
    const fetchMock = routeFetch({
      provider: () => sseProviderAnswer('Jupiter is the largest planet in the Solar System.'),
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await POST(
      chatRequest({ messages: [{ role: 'user', content: 'What is Jupiter?' }] }, 'route-visual', {
        'x-kavora-default-live': 'true',
      }),
    );
    expect(response.status).toBe(200);

    const events = readEvents(await response.text());
    // The visual lane resolved a verified photo and ran the lookup alongside the model.
    expect(fetchMock.mock.calls.some(([url]) => isWikipediaCall(url))).toBe(true);
    expect(events.some((event) => event.type === 'meta')).toBe(true);
  });

  it('non-visual coding turn performs no Wikipedia lookup and attaches no photo', async () => {
    const fetchMock = routeFetch({
      provider: () => sseProviderAnswer('Use a const assertion.'),
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await POST(
      chatRequest({
        messages: [{ role: 'user', content: 'fix this TypeScript syntax error' }],
      }, 'route-coding',
    ));
    const events = readEvents(await response.text());

    expect(fetchMock.mock.calls.some(([url]) => isWikipediaCall(url))).toBe(false);
    const text = answerText(events);
    expect(text).not.toContain('wikipedia.org');
    expect(text).not.toContain('![');
    expect(text.length).toBeGreaterThan(0);
    expect(events.some((event) => event.type === 'done')).toBe(true);
  });

  it('prepareVisualContext returns null for coding questions', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => Response.json(JUPITER_PAYLOAD));
    const coding = await prepareVisualContext('fix this TypeScript syntax error', {
      fetchImpl: fetchMock,
    });
    expect(coding).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('KAVORA_VISUALS=off skips visual enrichment entirely', async () => {
    vi.stubEnv('KAVORA_VISUALS', 'off');
    expect(isVisualEnhancementEnabled()).toBe(false);

    const fetchMock = routeFetch({
      provider: () => sseProviderAnswer('Jupiter is a gas giant.'),
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await POST(
      chatRequest(
        { messages: [{ role: 'user', content: 'What is Jupiter?' }] },
        'route-visuals-off',
        { 'x-kavora-default-live': 'true' },
      ),
    );
    expect(response.status).toBe(200);

    const events = readEvents(await response.text());
    const text = answerText(events);

    expect(fetchMock.mock.calls.some(([url]) => isWikipediaCall(url))).toBe(false);
    expect(text).not.toContain(`![Jupiter — Verified Photo]`);
    expect(text).toContain('Jupiter is a gas giant');
    expect(events.some((event) => event.type === 'done')).toBe(true);
  });
});
