/**
 * Microphone capture and PCM playback for Gemini Live sessions.
 *
 * Gemini Live exchanges raw 16-bit little-endian PCM: 16 kHz mono upstream,
 * 24 kHz mono downstream. Nothing here touches the network; the session
 * controller forwards the base64 chunks. Every browser API is feature-detected
 * so this module can be imported in tests and on the server without exploding.
 */

/** Capture frame size in samples (~128 ms at 16 kHz). */
export const CAPTURE_FRAME_SAMPLES = 2_048;
/** Input sample rate Gemini expects. */
export const INPUT_SAMPLE_RATE = 16_000;
/** Output sample rate Gemini streams back. */
export const OUTPUT_SAMPLE_RATE = 24_000;

export interface VoiceAudioTransport {
  /** Begin capturing; `onChunk` receives base64 16 kHz PCM. */
  start(onChunk: (base64: string) => void): Promise<void>;
  /** Stop capturing and release the microphone. */
  stop(): void;
  /** Queue one base64 24 kHz PCM chunk for playback. */
  play(base64: string): void;
  /** Drop everything queued (barge-in or session teardown). */
  flush(): void;
  /** True while the microphone is live. */
  isCapturing(): boolean;
}

/** Float samples in [-1, 1] to signed 16-bit PCM. */
export function floatToPcm16(samples: Float32Array): Int16Array {
  const pcm = new Int16Array(samples.length);
  for (let index = 0; index < samples.length; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index]));
    pcm[index] = clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff);
  }
  return pcm;
}

/** Signed 16-bit PCM to float samples in [-1, 1]. */
export function pcm16ToFloat(pcm: Int16Array): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(new ArrayBuffer(pcm.length * 4));
  for (let index = 0; index < pcm.length; index += 1) {
    samples[index] = pcm[index] / 0x8000;
  }
  return samples;
}

/** Base64 encode raw PCM bytes without blowing the call stack. */
export function encodePcmBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const step = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += step) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + step));
  }
  return btoa(binary);
}

/** Decode one base64 PCM chunk back to signed 16-bit samples. */
export function decodePcmBase64(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  // Copy into an aligned buffer before reinterpreting as Int16.
  const aligned = new Uint8Array(bytes.length);
  aligned.set(bytes);
  return new Int16Array(aligned.buffer, 0, Math.floor(aligned.length / 2));
}

type AudioContextCtor = new (options?: { sampleRate?: number }) => AudioContext;

function readAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** A transport that does nothing; used when audio is unavailable. */
export function createSilentAudioTransport(): VoiceAudioTransport {
  return {
    async start() {},
    stop() {},
    play() {},
    flush() {},
    isCapturing: () => false,
  };
}

/** Real browser transport. Throws a `NotAllowedError`-shaped error if the mic is blocked. */
export function createBrowserAudioTransport(): VoiceAudioTransport {
  let stream: MediaStream | null = null;
  let captureContext: AudioContext | null = null;
  let processor: ScriptProcessorNode | null = null;
  let source: MediaStreamAudioSourceNode | null = null;
  let playbackContext: AudioContext | null = null;
  let nextPlayTime = 0;
  const scheduled: AudioBufferSourceNode[] = [];

  function closePlayback(): void {
    for (const node of scheduled.splice(0)) {
      try {
        node.stop();
      } catch {
        // Already stopped.
      }
      node.disconnect();
    }
    nextPlayTime = 0;
  }

  function stopCapture(): void {
    if (processor) {
      processor.onaudioprocess = null;
      try {
        processor.disconnect();
      } catch {
        // Ignore double-disconnect.
      }
      processor = null;
    }
    if (source) {
      try {
        source.disconnect();
      } catch {
        // Ignore double-disconnect.
      }
      source = null;
    }
    if (captureContext) {
      void captureContext.close().catch(() => undefined);
      captureContext = null;
    }
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
  }

  return {
    async start(onChunk: (base64: string) => void): Promise<void> {
      const AudioContextImpl = readAudioContextCtor();
      const mediaDevices =
        typeof navigator !== 'undefined' ? (navigator.mediaDevices ?? null) : null;
      if (!AudioContextImpl || !mediaDevices?.getUserMedia) {
        throw new DOMException('Microphone capture is unavailable.', 'NotSupportedError');
      }

      stream = await mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });

      captureContext = new AudioContextImpl({ sampleRate: INPUT_SAMPLE_RATE });
      source = captureContext.createMediaStreamSource(stream);
      processor = captureContext.createScriptProcessor(CAPTURE_FRAME_SAMPLES, 1, 1);
      processor.onaudioprocess = (event) => {
        const channel = event.inputBuffer.getChannelData(0);
        onChunk(encodePcmBase64(floatToPcm16(channel)));
      };
      // ScriptProcessor only fires while connected to a destination; a muted
      // gain node keeps it running without echoing the microphone locally.
      const sink = captureContext.createGain();
      sink.gain.value = 0;
      source.connect(processor);
      processor.connect(sink);
      sink.connect(captureContext.destination);
    },

    stop(): void {
      stopCapture();
      closePlayback();
      if (playbackContext) {
        void playbackContext.close().catch(() => undefined);
        playbackContext = null;
      }
    },

    play(base64: string): void {
      const AudioContextImpl = readAudioContextCtor();
      if (!AudioContextImpl || !base64) return;
      playbackContext ??= new AudioContextImpl({ sampleRate: OUTPUT_SAMPLE_RATE });
      const samples = pcm16ToFloat(decodePcmBase64(base64));
      if (samples.length === 0) return;

      const buffer = playbackContext.createBuffer(1, samples.length, OUTPUT_SAMPLE_RATE);
      buffer.copyToChannel(samples, 0);

      const node = playbackContext.createBufferSource();
      node.buffer = buffer;
      node.connect(playbackContext.destination);

      const startAt = Math.max(playbackContext.currentTime, nextPlayTime);
      node.start(startAt);
      nextPlayTime = startAt + buffer.duration;
      scheduled.push(node);
      node.onended = () => {
        const index = scheduled.indexOf(node);
        if (index >= 0) scheduled.splice(index, 1);
        node.disconnect();
      };
    },

    flush(): void {
      closePlayback();
    },

    isCapturing: () => stream !== null,
  };
}
