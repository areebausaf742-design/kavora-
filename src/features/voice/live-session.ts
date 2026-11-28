import {
  buildLiveSetupMessage,
  buildLiveSocketUrl,
  buildToolResponseMessage,
  extractAudioChunks,
  extractFunctionCalls,
  extractTranscription,
  isLiveToolResultEmpty,
  isPermissionDeniedError,
  isTurnComplete,
  parseLiveServerMessage,
  type LiveFunctionCall,
  type LiveServerMessage,
  type LiveTokenResponse,
  type LiveTranscript,
  type LiveVoiceState,
} from './live-protocol';
import { createBrowserAudioTransport, type VoiceAudioTransport } from './audio-transport';

/**
 * Gemini Live voice session controller.
 *
 * Responsibilities, in one place so they can be tested without a browser:
 *  - fetch a single-use ephemeral token, then open the constrained WebSocket;
 *  - stream microphone PCM up and play 24 kHz PCM down;
 *  - keep only the official output transcription (never thought parts);
 *  - satisfy `toolCall` by calling the server tool route and replying with
 *    `toolResponse`;
 *  - expose exactly three states to the UI: idle, listening, speaking.
 *
 * Nothing in here reports tool, step, or reasoning status to the UI.
 */

export interface LiveSocketLike {
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: unknown) => void) | null;
}

export type LiveVoiceFailureCode = 'permission_denied' | 'unavailable' | 'tool_failed';

export interface LiveSessionDependencies {
  /** Mints an ephemeral token; defaults to `POST /api/live-token`. */
  fetchToken?: (signal: AbortSignal) => Promise<LiveTokenResponse>;
  /** Runs one function call; defaults to `POST /api/live-tool`. */
  fetchTool?: (call: LiveFunctionCall, signal: AbortSignal) => Promise<unknown>;
  /** WebSocket factory; injected by tests. */
  createSocket?: (url: string) => LiveSocketLike;
  /** Audio transport; injected by tests, real browser audio by default. */
  audio?: VoiceAudioTransport;
  onState?: (state: LiveVoiceState) => void;
  onTranscript?: (transcript: LiveTranscript) => void;
  onFailure?: (code: LiveVoiceFailureCode) => void;
}

export interface LiveVoiceSession {
  start(): Promise<void>;
  stop(): void;
  isActive(): boolean;
}

/** Frames kept while the socket is still handshaking (~1 s of audio). */
const MAX_PENDING_AUDIO_FRAMES = 8;

export function createLiveVoiceSession(deps: LiveSessionDependencies = {}): LiveVoiceSession {
  const audio = deps.audio ?? createBrowserAudioTransport();
  const fetchToken = deps.fetchToken ?? defaultFetchToken;
  const fetchTool = deps.fetchTool ?? defaultFetchTool;
  const createSocket =
    deps.createSocket ?? ((url: string) => new WebSocket(url) as unknown as LiveSocketLike);

  const abort = new AbortController();
  let socket: LiveSocketLike | null = null;
  let active = false;
  let setupComplete = false;
  let state: LiveVoiceState = 'idle';
  let assistantText = '';
  let pendingAudio: string[] = [];

  function setState(next: LiveVoiceState): void {
    if (state === next) return;
    state = next;
    deps.onState?.(next);
  }

  function sendJson(payload: unknown): void {
    if (!socket || !active) return;
    try {
      socket.send(JSON.stringify(payload));
    } catch {
      // A closed socket is handled by the close handler.
    }
  }

  function sendAudio(base64: string): void {
    if (!setupComplete) {
      pendingAudio.push(base64);
      if (pendingAudio.length > MAX_PENDING_AUDIO_FRAMES) pendingAudio.shift();
      return;
    }
    sendJson({ realtimeInput: { audio: { data: base64, mimeType: 'audio/pcm;rate=16000' } } });
  }

  function flushTranscript(): void {
    const text = assistantText.trim();
    assistantText = '';
    if (!text) return;
    deps.onTranscript?.({ role: 'assistant', text });
  }

  async function runToolCalls(calls: LiveFunctionCall[]): Promise<void> {
    const responses: { id: string; name: string; response: unknown }[] = [];
    let anyEmpty = false;

    for (const call of calls) {
      let response: unknown;
      try {
        response = await fetchTool(call, abort.signal);
      } catch {
        response = { ok: false, tool: call.name, query: '', summary: '', sources: [] };
      }
      if (isLiveToolResultEmpty(response)) anyEmpty = true;
      responses.push({ id: call.id, name: call.name, response });
    }

    if (!active) return;
    // Always answer the model, even with an empty result, or the turn stalls.
    sendJson(buildToolResponseMessage(responses));
    if (anyEmpty) deps.onFailure?.('tool_failed');
  }

  async function readFrameData(data: unknown): Promise<string | null> {
    if (typeof data === 'string') return data;
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      return data.text().catch(() => null);
    }
    if (data instanceof ArrayBuffer) {
      return new TextDecoder().decode(data);
    }
    return null;
  }

  async function handleFrame(data: unknown): Promise<void> {
    const raw = await readFrameData(data);
    if (raw === null) return;
    const message: LiveServerMessage | null = parseLiveServerMessage(raw);
    if (!message) return;

    if (message.setupComplete) {
      setupComplete = true;
      const queued = pendingAudio;
      pendingAudio = [];
      for (const frame of queued) sendAudio(frame);
      setState('listening');
      return;
    }

    const audioChunks = extractAudioChunks(message);
    if (audioChunks.length > 0) {
      setState('speaking');
      for (const chunk of audioChunks) audio.play(chunk);
    }

    // Only the official output transcription is kept; model text parts, which
    // may contain reasoning, are never read here.
    assistantText += extractTranscription(message);

    if (message.serverContent?.interrupted) {
      audio.flush();
      assistantText = '';
      setState('listening');
      return;
    }

    if (isTurnComplete(message)) {
      flushTranscript();
      setState('listening');
    }

    const calls = extractFunctionCalls(message);
    if (calls.length > 0) await runToolCalls(calls);
  }

  function stopSession(): void {
    if (!active && !socket) {
      teardown();
      return;
    }
    active = false;
    abort.abort();

    const closing = socket;
    socket = null;
    if (closing) {
      closing.onopen = null;
      closing.onmessage = null;
      closing.onerror = null;
      closing.onclose = null;
      try {
        closing.close(1000, 'client ended session');
      } catch {
        // Already closed.
      }
    }
    teardown();
  }

  function teardown(): void {
    setupComplete = false;
    pendingAudio = [];
    assistantText = '';
    try {
      audio.stop();
    } catch {
      // Audio teardown is best-effort.
    }
    setState('idle');
  }

  return {
    async start(): Promise<void> {
      if (active) return;
      active = true;
      setState('listening');

      try {
        const token = await fetchToken(abort.signal);
        if (!active) return;

        socket = createSocket(buildLiveSocketUrl(token.token, token.websocketUrl));

        socket.onopen = () => {
          if (!active || !socket) return;
          socket.send(JSON.stringify(buildLiveSetupMessage(token.model)));
          void audio
            .start((base64) => sendAudio(base64))
            .catch((error: unknown) => {
              if (!active) return;
              deps.onFailure?.(
                isPermissionDeniedError(error) ? 'permission_denied' : 'unavailable',
              );
              stopSession();
            });
        };

        socket.onmessage = (event) => {
          void handleFrame(event.data);
        };

        socket.onerror = () => {
          if (!active) return;
          deps.onFailure?.('unavailable');
          stopSession();
        };

        socket.onclose = () => {
          if (!active) return;
          // The server closes sessions after ~10 minutes; ending quietly is
          // better than a scary error banner, so only report real failures.
          stopSession();
        };
      } catch (error) {
        active = false;
        teardown();
        deps.onFailure?.(isPermissionDeniedError(error) ? 'permission_denied' : 'unavailable');
      }
    },

    stop: stopSession,

    isActive: () => active,
  };
}

/** Default token fetch: `POST /api/live-token`, never carrying a key. */
export async function defaultFetchToken(signal?: AbortSignal): Promise<LiveTokenResponse> {
  const response = await globalThis.fetch('/api/live-token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ surface: 'voice' }),
    cache: 'no-store',
    signal,
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error('Live voice session could not be started.');
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Live voice session could not be started.');
  }

  const record = payload as Record<string, unknown>;
  if (typeof record.token !== 'string' || typeof record.model !== 'string') {
    throw new Error('Live voice session could not be started.');
  }

  return {
    token: record.token,
    model: record.model,
    websocketUrl: typeof record.websocketUrl === 'string' ? record.websocketUrl : undefined,
    apiVersion: typeof record.apiVersion === 'string' ? record.apiVersion : undefined,
    expiresAt: typeof record.expiresAt === 'string' ? record.expiresAt : undefined,
    newSessionExpiresAt:
      typeof record.newSessionExpiresAt === 'string' ? record.newSessionExpiresAt : undefined,
  };
}

/** Default tool execution: `POST /api/live-tool` with the model's arguments. */
export async function defaultFetchTool(
  call: LiveFunctionCall,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await globalThis.fetch('/api/live-tool', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: call.name, args: call.args }),
    cache: 'no-store',
    signal,
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    // A clean empty result keeps the turn answerable without leaking details.
    return { ok: false, tool: call.name, query: '', summary: '', sources: [] };
  }
  return payload;
}
