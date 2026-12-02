'use client';

import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import {
  AlertCircle,
  Gauge,
  Mic,
  Play,
  Radio,
  Square,
  Volume2,
} from 'lucide-react';
import { toast } from 'sonner';
import { BottomSheet, SheetOption } from '../BottomSheet';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';

export const VOICE_SETTINGS_STORAGE_KEY = 'kavora.voice.settings.v1';

export const PLAYBACK_SPEED_OPTIONS = [
  { value: 0.75, label: '0.75x' },
  { value: 1, label: '1x (Normal)' },
  { value: 1.25, label: '1.25x' },
  { value: 1.5, label: '1.5x' },
  { value: 2, label: '2x' },
] as const;

export interface VoicePreferences {
  voiceURI: string;
  playbackSpeed: number;
  autoRead: boolean;
}

const DEFAULT_VOICE_PREFERENCES: VoicePreferences = {
  voiceURI: '',
  playbackSpeed: 1,
  autoRead: false,
};

interface VoiceOption {
  voiceURI: string;
  name: string;
  lang: string;
}

function isValidSpeed(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    PLAYBACK_SPEED_OPTIONS.some((option) => option.value === value)
  );
}

function readVoicePreferences(): VoicePreferences {
  if (typeof window === 'undefined') return DEFAULT_VOICE_PREFERENCES;
  try {
    const raw = window.localStorage.getItem(VOICE_SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_VOICE_PREFERENCES;
    const parsed = JSON.parse(raw) as Partial<VoicePreferences> | null;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_VOICE_PREFERENCES;
    return {
      voiceURI: typeof parsed.voiceURI === 'string' ? parsed.voiceURI : '',
      playbackSpeed: isValidSpeed(parsed.playbackSpeed) ? parsed.playbackSpeed : 1,
      autoRead: typeof parsed.autoRead === 'boolean' ? parsed.autoRead : false,
    };
  } catch {
    return DEFAULT_VOICE_PREFERENCES;
  }
}

function writeVoicePreferences(prefs: VoicePreferences): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(VOICE_SETTINGS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Private-mode or quota failures must not break voice settings UI.
  }
}

function getAudioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null;
  const win = window as Window & {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

interface VoiceErrorBoundaryState {
  hasError: boolean;
  message: string;
}

export class VoiceErrorBoundary extends Component<
  { children: ReactNode },
  VoiceErrorBoundaryState
> {
  state: VoiceErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): VoiceErrorBoundaryState {
    return {
      hasError: true,
      message:
        error?.message ||
        'Voice controls could not be initialized in this browser.',
    };
  }

  componentDidCatch(): void {
    // Handled gracefully via fallback UI.
  }

  render() {
    if (this.state.hasError) {
      return (
        <SettingsCard label="Voice unavailable">
          <div className="kv-settings-copy flex flex-col gap-3">
            <div className="flex items-center gap-2 font-medium text-[var(--danger)]">
              <AlertCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span>Voice initialization error</span>
            </div>
            <p className="m-0 text-sm text-[var(--kv-settings-muted)]">
              {this.state.message}
            </p>
            <button
              type="button"
              className="kv-settings-submit"
              onClick={() => this.setState({ hasError: false, message: '' })}
            >
              Retry voice setup
            </button>
          </div>
        </SettingsCard>
      );
    }
    return this.props.children;
  }
}

const emptySubscribe = () => () => {};

function VoiceControls() {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [prefs, setPrefs] = useState<VoicePreferences>(DEFAULT_VOICE_PREFERENCES);
  const [voices, setVoices] = useState<VoiceOption[]>([]);
  const [speechSupported, setSpeechSupported] = useState(false);
  const [micSupported, setMicSupported] = useState(false);
  const [sheet, setSheet] = useState<'voice' | 'speed' | null>(null);
  const [speaking, setSpeaking] = useState(false);

  const [micTesting, setMicTesting] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micStatus, setMicStatus] = useState<string>('Not tested');

  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const stopMicTest = useCallback((nextStatus?: string) => {
    if (rafRef.current !== null && typeof window !== 'undefined') {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors during cleanup.
        }
      }
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      try {
        void audioCtxRef.current.close();
      } catch {
        // Ignore close errors.
      }
      audioCtxRef.current = null;
    }
    if (mountedRef.current) {
      setMicTesting(false);
      setMicLevel(0);
      if (nextStatus) setMicStatus(nextStatus);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    let synth: SpeechSynthesis | null = null;
    let handleVoicesChanged: (() => void) | null = null;

    const init = async () => {
      await Promise.resolve();
      if (!mountedRef.current) return;

      setPrefs(readVoicePreferences());
      const hasMic =
        typeof navigator !== 'undefined' &&
        typeof navigator.mediaDevices?.getUserMedia === 'function';
      setMicSupported(hasMic);

      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          synth = window.speechSynthesis;
          if (synth) {
            setSpeechSupported(true);
            const loadVoices = () => {
              if (!mountedRef.current || !synth) return;
              try {
                const list = synth.getVoices().map((voice) => ({
                  voiceURI: voice.voiceURI,
                  name: voice.name,
                  lang: voice.lang,
                }));
                setVoices(list);
              } catch {
                setVoices([]);
              }
            };
            loadVoices();
            handleVoicesChanged = loadVoices;
            if (typeof synth.addEventListener === 'function') {
              synth.addEventListener('voiceschanged', handleVoicesChanged);
            }
          }
        } catch {
          setSpeechSupported(false);
        }
      }
    };

    void init();

    return () => {
      mountedRef.current = false;
      if (synth && handleVoicesChanged && typeof synth.removeEventListener === 'function') {
        try {
          synth.removeEventListener('voiceschanged', handleVoicesChanged);
        } catch {
          // Ignore cleanup errors.
        }
      }
      if (synth) {
        try {
          synth.cancel();
        } catch {
          // Ignore cancel errors.
        }
      }
      stopMicTest();
    };
  }, [stopMicTest]);

  const updatePrefs = useCallback((patch: Partial<VoicePreferences>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      writeVoicePreferences(next);
      return next;
    });
  }, []);

  const selectedVoiceLabel = useMemo(() => {
    if (!prefs.voiceURI) return 'System default';
    const match = voices.find((voice) => voice.voiceURI === prefs.voiceURI);
    return match ? match.name : 'System default';
  }, [prefs.voiceURI, voices]);

  const selectedSpeedLabel = useMemo(() => {
    const match = PLAYBACK_SPEED_OPTIONS.find(
      (option) => option.value === prefs.playbackSpeed,
    );
    return match ? match.label : `${prefs.playbackSpeed}x`;
  }, [prefs.playbackSpeed]);

  const togglePreview = useCallback(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      toast.error('Speech synthesis is not supported in this browser.');
      return;
    }
    try {
      const synth = window.speechSynthesis;
      if (!synth) {
        toast.error('Speech synthesis is not supported in this browser.');
        return;
      }
      if (speaking) {
        synth.cancel();
        setSpeaking(false);
        return;
      }
      synth.cancel();
      const utterance = new SpeechSynthesisUtterance(
        'Hello, this is your Kavora voice preview.',
      );
      utterance.rate = prefs.playbackSpeed;
      if (prefs.voiceURI) {
        const chosen = synth
          .getVoices()
          .find((voice) => voice.voiceURI === prefs.voiceURI);
        if (chosen) utterance.voice = chosen;
      }
      utterance.onend = () => {
        if (mountedRef.current) setSpeaking(false);
      };
      utterance.onerror = () => {
        if (mountedRef.current) setSpeaking(false);
      };
      setSpeaking(true);
      synth.speak(utterance);
    } catch {
      setSpeaking(false);
      toast.error('Could not play voice preview.');
    }
  }, [prefs.playbackSpeed, prefs.voiceURI, speaking]);

  const toggleMicTest = useCallback(async () => {
    if (micTesting) {
      stopMicTest('Microphone ready');
      return;
    }
    if (
      typeof navigator === 'undefined' ||
      typeof navigator.mediaDevices?.getUserMedia !== 'function'
    ) {
      setMicStatus('Not supported');
      toast.error('Microphone access is not supported in this browser.');
      return;
    }

    setMicStatus('Requesting permission…');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current) {
        for (const track of stream.getTracks()) track.stop();
        return;
      }
      streamRef.current = stream;
      setMicTesting(true);
      setMicStatus('Listening…');

      const AudioCtx = getAudioContextConstructor();
      if (AudioCtx) {
        try {
          const audioCtx = new AudioCtx();
          audioCtxRef.current = audioCtx;
          const source = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 256;
          source.connect(analyser);
          const samples = new Uint8Array(analyser.frequencyBinCount);

          const tick = () => {
            if (!mountedRef.current || !streamRef.current) return;
            analyser.getByteTimeDomainData(samples);
            let peak = 0;
            for (let i = 0; i < samples.length; i += 1) {
              const amplitude = Math.abs(samples[i] - 128) / 128;
              if (amplitude > peak) peak = amplitude;
            }
            setMicLevel(Math.min(100, Math.round(peak * 180)));
            rafRef.current = window.requestAnimationFrame(tick);
          };
          rafRef.current = window.requestAnimationFrame(tick);
        } catch {
          // AudioContext meter is optional; stream acquisition already succeeded.
        }
      }
    } catch (error) {
      const name = error instanceof DOMException ? error.name : '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setMicStatus('Permission denied');
        toast.error('Microphone permission denied. Allow access in browser settings.');
      } else if (name === 'NotFoundError') {
        setMicStatus('No microphone found');
        toast.error('No microphone detected on this device.');
      } else {
        setMicStatus('Unavailable');
        toast.error('Could not access microphone.');
      }
    }
  }, [micTesting, stopMicTest]);

  return (
    <>
      <SettingsCard label="Voice output">
        <SettingsRow
          label="Voice model"
          value={mounted ? selectedVoiceLabel : 'System default'}
          icon={Volume2}
          onClick={() => setSheet('voice')}
        />
        <SettingsRow
          label="Playback speed"
          value={mounted ? selectedSpeedLabel : '1x (Normal)'}
          icon={Gauge}
          onClick={() => setSheet('speed')}
        />
        <SettingsRow
          label="Auto-read responses"
          icon={Radio}
          toggle={{
            checked: mounted ? prefs.autoRead : false,
            onChange: (checked) => updatePrefs({ autoRead: checked }),
          }}
        />
        <SettingsRow
          label={speaking ? 'Stop preview' : 'Preview voice'}
          value={
            mounted && !speechSupported
              ? 'Unavailable'
              : speaking
                ? 'Playing…'
                : 'Test speech'
          }
          icon={speaking ? Square : Play}
          onClick={togglePreview}
        />
      </SettingsCard>

      <SettingsCard label="Microphone">
        <SettingsRow
          label={micTesting ? 'Stop microphone test' : 'Test microphone'}
          value={mounted && !micSupported ? 'Unavailable' : micStatus}
          icon={micTesting ? Square : Mic}
          onClick={() => void toggleMicTest()}
        />
        {micTesting ? (
          <div className="px-4 py-3 border-t border-[var(--kv-settings-border)]">
            <div className="flex items-center justify-between text-sm text-[var(--kv-settings-muted)] mb-2">
              <span>Input level</span>
              <span className="tabular-nums">{micLevel}%</span>
            </div>
            <div
              role="progressbar"
              aria-label="Microphone input level"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={micLevel}
              className="h-2 w-full overflow-hidden rounded-full bg-[var(--kv-settings-border)]"
            >
              <div
                className="h-full rounded-full bg-[var(--kv-settings-text)] transition-[width] duration-75"
                style={{ width: `${micLevel}%` }}
              />
            </div>
          </div>
        ) : null}
        <SettingsRow label="Open chat" icon={Mic} href="/" />
      </SettingsCard>

      <p className="kv-settings-note">
        Use the microphone in the chat composer to start a live voice conversation.
        Voice output preferences are saved on this device.
      </p>

      <BottomSheet
        open={sheet === 'voice'}
        onClose={() => setSheet(null)}
        title="Voice model"
        listRole="radiogroup"
      >
        <SheetOption
          label="System default"
          selected={prefs.voiceURI === ''}
          onSelect={() => {
            updatePrefs({ voiceURI: '' });
            setSheet(null);
          }}
        />
        {voices.map((voice) => (
          <SheetOption
            key={voice.voiceURI}
            label={`${voice.name} (${voice.lang})`}
            selected={prefs.voiceURI === voice.voiceURI}
            onSelect={() => {
              updatePrefs({ voiceURI: voice.voiceURI });
              setSheet(null);
            }}
          />
        ))}
        {voices.length === 0 ? (
          <p className="kv-settings-sheet-copy">
            {speechSupported
              ? 'No extra system voices reported yet. System default will be used.'
              : 'Speech synthesis is not available in this browser.'}
          </p>
        ) : null}
      </BottomSheet>

      <BottomSheet
        open={sheet === 'speed'}
        onClose={() => setSheet(null)}
        title="Playback speed"
        listRole="radiogroup"
      >
        {PLAYBACK_SPEED_OPTIONS.map((option) => (
          <SheetOption
            key={option.value}
            label={option.label}
            selected={prefs.playbackSpeed === option.value}
            onSelect={() => {
              updatePrefs({ playbackSpeed: option.value });
              setSheet(null);
            }}
          />
        ))}
      </BottomSheet>
    </>
  );
}

export function VoiceSection() {
  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Voice" backHref="/settings" />
      <div className="kv-settings-cards">
        <VoiceErrorBoundary>
          <VoiceControls />
        </VoiceErrorBoundary>
      </div>
    </div>
  );
}
