/**
 * Spec-driven TDD tests for Task 1 & Task 3:
 *   - Client-side VAD (`@ricky0123/vad-web`) automatically triggers Groq Whisper
 *     transcription on `onSpeechEnd` without clicking 'Stop'.
 *   - Optimistic UI: immediately shows transcribing state on speech end, populates
 *     the shaped transcript in the composer, and automatically fires `onSend` for
 *     perceived zero-latency voice chat.
 *   - Production CSP (`src/proxy.ts`) includes `'wasm-unsafe-eval'` for Silero VAD
 *     ONNX WebAssembly without introducing `'unsafe-eval'`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextRequest } from 'next/server';

const vadSpies = vi.hoisted(() => {
  type VadCallbacks = {
    onSpeechStart?: () => void;
    onSpeechEnd?: (audio: Float32Array) => void | Promise<void>;
    onFrameProcessed?: (probs: { isSpeech: number; notSpeech: number }, frame: Float32Array) => void;
    onVADMisfire?: () => void;
  };
  const instances: Array<{
    options: VadCallbacks & Record<string, unknown>;
    started: number;
    paused: number;
    destroyed: number;
  }> = [];
  let enabled = true;
  const micVadNew = vi.fn(async (options: VadCallbacks & Record<string, unknown> = {}) => {
    if (!enabled) throw new Error('VAD unavailable');
    const instance = {
      options,
      listening: true,
      started: 1,
      paused: 0,
      destroyed: 0,
      start: vi.fn(async () => {
        instance.started += 1;
        instance.listening = true;
      }),
      pause: vi.fn(async () => {
        instance.paused += 1;
        instance.listening = false;
      }),
      destroy: vi.fn(async () => {
        instance.destroyed += 1;
        instance.listening = false;
      }),
    };
    instances.push(instance);
    return instance;
  });

  return {
    instances,
    micVadNew,
    setEnabled(next: boolean) {
      enabled = next;
    },
    reset() {
      instances.length = 0;
      micVadNew.mockClear();
      enabled = true;
    },
  };
});

vi.mock('@ricky0123/vad-web', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@ricky0123/vad-web')>();
  return {
    ...actual,
    MicVAD: {
      new: vadSpies.micVadNew,
    },
  };
});

import { ComposerDock } from '@/components/chat/ComposerDock';
import { dictationSettingsStore } from '@/features/voice/dictation/dictation-settings';
import { proxy } from '@/proxy';

describe('VAD + Groq Whisper + Optimistic Voice UI', () => {
  beforeEach(() => {
    vadSpies.reset();
    dictationSettingsStore.resetForTests();
    Object.defineProperty(navigator, 'mediaDevices', {
      value: {
        getUserMedia: vi.fn().mockResolvedValue({
          getTracks: () => [{ stop: vi.fn() }],
        }),
      },
      configurable: true,
    });
    (window as unknown as Record<string, unknown>).AudioContext = class FakeAudioContext {
      sampleRate = 16000;
      close = vi.fn().mockResolvedValue(undefined);
    };
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    dictationSettingsStore.resetForTests();
    delete (window as unknown as Record<string, unknown>).AudioContext;
  });

  it('starts @ricky0123/vad-web MicVAD, shows optimistic transcribing state on speech end, and auto-fires onSend without clicking Stop', async () => {
    let resolveWhisper!: (res: Response) => void;
    const whisperPromise = new Promise<Response>((resolve) => {
      resolveWhisper = resolve;
    });

    const fetchMock = vi.fn<typeof fetch>(() => whisperPromise);
    vi.stubGlobal('fetch', fetchMock);

    const onSend = vi.fn(() => true);
    const onDraftChange = vi.fn();

    render(
      <ComposerDock
        streaming={false}
        onSend={onSend}
        onStop={vi.fn()}
        extended={true}
        onExtendedChange={vi.fn()}
        onDraftChange={onDraftChange}
      />,
    );

    const micButton = screen.getByRole('button', { name: 'Start voice dictation' });
    expect(micButton).not.toBeDisabled();
    fireEvent.click(micButton);

    await waitFor(() => expect(vadSpies.instances).toHaveLength(1));
    const vad = vadSpies.instances[0]!;
    expect(vad.options.baseAssetPath).toBe('/vad/');
    expect(vad.options.onnxWASMBasePath).toBe('/vad/');

    // Simulate user speaking and pausing (VAD detects end of speech automatically — NO Stop click!)
    const speechSamples = new Float32Array(1600).fill(0.25);
    act(() => {
      vad.options.onSpeechStart?.();
      void vad.options.onSpeechEnd?.(speechSamples);
    });

    // Immediately enters optimistic transcribing state before network resolves
    await waitFor(() => {
      const bar = screen.getByTestId('dictation-bar');
      expect(bar).toHaveAttribute('data-transcribing', 'true');
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toBe('/api/tools');
    expect(init?.method).toBe('POST');
    expect(init?.body).toBeInstanceOf(FormData);
    expect((init?.body as FormData).get('action')).toBe('voice.transcribe');

    // Resolve Groq Whisper transcription
    await act(async () => {
      resolveWhisper(
        Response.json({
          ok: true,
          action: 'voice.transcribe',
          text: 'um what is refraction question mark',
          model: 'whisper-large-v3-turbo',
          durationMs: 85,
        }),
      );
    });

    // Transcript is shaped ("What is refraction?"), optimistic draft observed, and chat request auto-fired!
    await waitFor(() => {
      expect(onSend).toHaveBeenCalledWith('What is refraction?', true, false, false, []);
    });
    expect(onDraftChange).toHaveBeenCalledWith('What is refraction?');
  });

  it('allows WebAssembly compilation via wasm-unsafe-eval in production CSP without enabling unsafe-eval', () => {
    vi.stubEnv('NODE_ENV', 'production');
    const res = proxy(new NextRequest('https://kavora.example.com/'));
    const csp = res.headers.get('content-security-policy') ?? '';
    const scriptSrc =
      csp
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('script-src ')) ?? '';

    expect(scriptSrc).toContain("'wasm-unsafe-eval'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
  });
});
