import { createElement } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { VoiceButton } from '@/features/voice/VoiceButton';
import {
  createLiveVoiceSession,
  defaultFetchToken,
  type LiveSocketLike,
} from '@/features/voice/live-session';
import {
  LIVE_VOICE_FAILURE_MESSAGE,
  LIVE_VOICE_PERMISSION_MESSAGE,
  type LiveTranscript,
  type LiveVoiceState,
} from '@/features/voice/live-protocol';

const TOKEN = 'auth_tokens/agent5-voice';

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

function fakeAudio(overrides: { start?: () => Promise<void> } = {}) {
  return {
    start: vi.fn(overrides.start ?? (async () => {})),
    stop: vi.fn(),
    play: vi.fn(),
    flush: vi.fn(),
    isCapturing: () => true,
  };
}

async function settle(): Promise<void> {
  for (let tick = 0; tick < 12; tick += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

function tokenResponse() {
  return { token: TOKEN, model: 'gemini-3.8-live' };
}

describe('Gemini Live session controller', () => {
  it('explicitly requests AUDIO in the client setup sent to the constrained socket', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const session = createLiveVoiceSession({
      fetchToken: async () => tokenResponse(),
      createSocket: () => socket,
      audio: fakeAudio(),
    });

    await session.start();
    socket.open();
    await settle();

    const setup = socket.frames().find((frame) => 'setup' in frame)?.setup as {
      generationConfig?: { responseModalities?: string[] };
    };
    expect(setup.generationConfig?.responseModalities).toEqual(['AUDIO']);
    session.stop();
  });

  it('does not mint duplicate tokens or sockets for overlapping start attempts', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const fetchToken = vi.fn(async () => tokenResponse());
    const createSocket = vi.fn(() => socket);
    const session = createLiveVoiceSession({
      fetchToken,
      createSocket,
      audio: fakeAudio(),
    });

    await Promise.all([session.start(), session.start()]);
    expect(fetchToken).toHaveBeenCalledTimes(1);
    expect(createSocket).toHaveBeenCalledTimes(1);
    session.stop();
  });

  it('times out a stalled setup and releases the socket and microphone', async () => {
    vi.useFakeTimers();
    try {
      const socket = new FakeSocket('wss://example.test/live');
      const audio = fakeAudio();
      const onFailure = vi.fn();
      const session = createLiveVoiceSession({
        fetchToken: async () => tokenResponse(),
        createSocket: () => socket,
        audio,
        onFailure,
      });

      await session.start();
      socket.open();
      await vi.advanceTimersByTimeAsync(15_001);

      expect(onFailure).toHaveBeenCalledWith('unavailable');
      expect(socket.closed).toBe(true);
      expect(audio.stop).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('preserves actionable token error codes and rejects an insecure upstream URL', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(
      { error: { code: 'LIVE_DISABLED', message: 'disabled' } },
      { status: 503 },
    )));
    await expect(defaultFetchToken()).rejects.toMatchObject({
      code: 'LIVE_DISABLED',
      failure: 'disabled',
    });

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      token: TOKEN,
      model: 'gemini-3.8-live',
      websocketUrl: 'https://attacker.example/live',
    })));
    await expect(defaultFetchToken()).rejects.toMatchObject({
      code: 'LIVE_UPSTREAM_ERROR',
      failure: 'upstream_error',
    });
    vi.unstubAllGlobals();
  });
  it('keeps only the official transcript and drops every thought part', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const audio = fakeAudio();
    const transcripts: LiveTranscript[] = [];
    const states: LiveVoiceState[] = [];

    const session = createLiveVoiceSession({
      fetchToken: async () => tokenResponse(),
      createSocket: () => socket,
      audio,
      onTranscript: (transcript) => transcripts.push(transcript),
      onState: (state) => states.push(state),
    });

    await session.start();
    socket.open();
    await settle();

    socket.emit({
      serverContent: {
        modelTurn: {
          parts: [
            { text: 'SECRET-REASONING: the user probably means the second option', thought: true },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } },
            { text: 'SECRET-REASONING-CONTINUATION', thought: true },
            { inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'BBBB' } },
          ],
        },
        outputTranscription: { text: 'It peaks in 2025.' },
        turnComplete: true,
      },
    });
    await settle();

    expect(transcripts).toEqual([{ role: 'assistant', text: 'It peaks in 2025.' }]);
    expect(JSON.stringify(transcripts)).not.toContain('SECRET-REASONING');
    // Thought parts never make it to playback either.
    expect(audio.play).toHaveBeenCalledTimes(2);
    expect(states).toContain('speaking');
    expect(states.at(-1)).toBe('listening');

    session.stop();
    expect(socket.closed).toBe(true);
    expect(audio.stop).toHaveBeenCalled();
  });

  it('stops playback and returns to listening when the user barges in', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const audio = fakeAudio();
    const transcripts: LiveTranscript[] = [];

    const session = createLiveVoiceSession({
      fetchToken: async () => tokenResponse(),
      createSocket: () => socket,
      audio,
      onTranscript: (transcript) => transcripts.push(transcript),
    });

    await session.start();
    socket.open();
    await settle();

    socket.emit({
      serverContent: {
        modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAA' } }] },
        outputTranscription: { text: 'Half a sent' },
      },
    });
    await settle();
    socket.emit({ serverContent: { interrupted: true } });
    await settle();

    expect(audio.flush).toHaveBeenCalled();
    // The cut-off sentence is discarded rather than shown as a final answer.
    expect(transcripts).toEqual([]);

    session.stop();
  });

  it('streams microphone audio upstream only after the setup handshake', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const capture: { onChunk: ((base64: string) => void) | null } = { onChunk: null };
    const audio = {
      start: vi.fn(async (onChunk: (base64: string) => void) => {
        capture.onChunk = onChunk;
      }),
      stop: vi.fn(),
      play: vi.fn(),
      flush: vi.fn(),
      isCapturing: () => true,
    };

    const session = createLiveVoiceSession({
      fetchToken: async () => tokenResponse(),
      createSocket: () => socket,
      audio,
    });

    await session.start();
    socket.open();
    await settle();
    // Frames captured before `setupComplete` are held back, then flushed.
    capture.onChunk?.('PRE-SETUP-FRAME');
    await settle();
    expect(socket.frames().some((frame) => 'realtimeInput' in frame)).toBe(false);

    socket.emit({ setupComplete: {} });
    await settle();
    capture.onChunk?.('UCM-FRAME');
    await settle();

    const realtimeFrames = socket
      .frames()
      .filter((frame) => 'realtimeInput' in frame)
      .map((frame) => frame.realtimeInput as { audio: { mimeType: string; data: string } });
    expect(realtimeFrames.map((frame) => frame.audio.data)).toEqual([
      'PRE-SETUP-FRAME',
      'UCM-FRAME',
    ]);
    expect(realtimeFrames[0]!.audio.mimeType).toBe('audio/pcm;rate=16000');

    session.stop();
  });
});

describe('voice mic control', () => {
  it('shows an actionable configuration error from the token endpoint', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const rendered = render(
      createElement(VoiceButton, {
        sessionDeps: {
          fetchToken: async () => {
            throw Object.assign(new Error('Voice is not configured on this server.'), {
              code: 'LIVE_NOT_CONFIGURED',
              failure: 'not_configured',
            });
          },
          createSocket: () => socket,
          audio: fakeAudio(),
        },
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Voice input' }));
      await settle();
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Voice is not configured on this server. Ask the site owner to configure Gemini Live.');
    rendered.unmount();
  });
  it('shows only the mic state and the final transcript, never thought content', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const audio = fakeAudio();
    const transcripts: LiveTranscript[] = [];

    const rendered = render(
      createElement(VoiceButton, {
        onFinalTranscript: (transcript: LiveTranscript) => transcripts.push(transcript),
        sessionDeps: {
          fetchToken: async () => tokenResponse(),
          createSocket: () => socket,
          audio,
        },
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Voice input' }));
      await settle();
    });

    expect(screen.getByRole('button', { name: 'Voice input' })).toHaveAttribute(
      'data-voice-state',
      'listening',
    );
    expect(screen.getByText('Listening')).toBeInTheDocument();

    await act(async () => {
      socket.open();
      socket.emit({
        serverContent: {
          modelTurn: {
            parts: [{ text: 'SECRET-REASONING: internal plan', thought: true }],
          },
          outputTranscription: { text: 'Yes, that is correct.' },
          turnComplete: true,
        },
      });
      await settle();
    });

    expect(transcripts).toEqual([{ role: 'assistant', text: 'Yes, that is correct.' }]);
    expect(screen.queryByText(/SECRET-REASONING/)).toBeNull();
    // No tool, step, or reasoning status is ever rendered.
    expect(screen.queryByText(/searching/i)).toBeNull();
    expect(screen.queryByText(/tool/i)).toBeNull();

    rendered.unmount();
    expect(socket.closed).toBe(true);
  });

  it('shows the fixed failure sentence when a voice search returns nothing usable', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const audio = fakeAudio();

    const rendered = render(
      createElement(VoiceButton, {
        sessionDeps: {
          fetchToken: async () => tokenResponse(),
          createSocket: () => socket,
          audio,
          fetchTool: async () => ({ ok: false, sources: [], summary: '', query: '' }),
        },
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Voice input' }));
      await settle();
    });

    await act(async () => {
      socket.open();
      socket.emit({
        toolCall: { functionCalls: [{ id: 'call-9', name: 'web_search', args: { query: 'x' } }] },
      });
      await settle();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(LIVE_VOICE_FAILURE_MESSAGE);

    rendered.unmount();
    expect(socket.closed).toBe(true);
  });

  it('handles a denied microphone without leaving the session running', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const audio = fakeAudio({
      start: async () => {
        throw new DOMException('Permission denied', 'NotAllowedError');
      },
    });

    const rendered = render(
      createElement(VoiceButton, {
        sessionDeps: {
          fetchToken: async () => tokenResponse(),
          createSocket: () => socket,
          audio,
        },
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Voice input' }));
      await settle();
    });

    await act(async () => {
      socket.open();
      await settle();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(LIVE_VOICE_PERMISSION_MESSAGE);
    expect(screen.getByRole('button', { name: 'Voice input' })).toHaveAttribute(
      'data-voice-state',
      'idle',
    );
    expect(socket.closed).toBe(true);
    expect(audio.stop).toHaveBeenCalled();

    rendered.unmount();
  });

  it('closes the socket and releases the microphone on unmount', async () => {
    const socket = new FakeSocket('wss://example.test/live');
    const audio = fakeAudio();

    const rendered = render(
      createElement(VoiceButton, {
        sessionDeps: {
          fetchToken: async () => tokenResponse(),
          createSocket: () => socket,
          audio,
        },
      }),
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Voice input' }));
      await settle();
    });

    await act(async () => {
      socket.open();
      await settle();
    });

    expect(socket.closed).toBe(false);
    expect(audio.start).toHaveBeenCalledTimes(1);

    rendered.unmount();

    expect(socket.closed).toBe(true);
    expect(audio.stop).toHaveBeenCalled();
    expect(socket.sent.every((frame) => typeof frame === 'string')).toBe(true);
  });
});
