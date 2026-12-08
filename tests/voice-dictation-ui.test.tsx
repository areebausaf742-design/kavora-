/**
 * Precision-dictation UI evaluation (jsdom).
 *
 * Covers the component layer the browser research pinned: live caption bar
 * with waveform and confidence hint, controlled dictation button states,
 * the settings card (language, toggles, custom vocabulary), and the full
 * composer flow — stub SpeechRecognition -> interim caption -> committed
 * transcript lands in the draft -> stop -> hotkey restart.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { DictationBar } from '@/components/chat/DictationBar';
import { DictationButton } from '@/components/chat/DictationButton';
import { DictationSettingsCard } from '@/features/voice/dictation/DictationSettingsCard';
import { dictationSettingsStore } from '@/features/voice/dictation/dictation-settings';
import type { SpeechRecognitionLike } from '@/features/voice/dictation/dictation-engine';

/* ------------------------------ fakes ------------------------------ */

class FakeRecognition implements SpeechRecognitionLike {
  static instances: FakeRecognition[] = [];
  continuous = false;
  interimResults = false;
  lang = '';
  maxAlternatives = 1;
  started = 0;
  stopped = 0;
  aborted = 0;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }
  start(): void {
    this.started += 1;
  }
  stop(): void {
    this.stopped += 1;
  }
  abort(): void {
    this.aborted += 1;
  }
  emit(event: unknown): void {
    this.onresult?.(event);
  }
  emitEnd(): void {
    this.onend?.();
  }
}

const resultEvent = (
  resultIndex: number,
  results: Array<{ transcript: string; confidence: number; isFinal: boolean }>,
) => ({
  resultIndex,
  results: results.map((result, offset) => ({
    isFinal: result.isFinal,
    length: 1,
    0: { transcript: result.transcript, confidence: result.confidence },
    [offset]: { transcript: result.transcript, confidence: result.confidence },
  })),
});

function stubSpeechRecognition(): void {
  FakeRecognition.instances = [];
  (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
}

function clearSpeechRecognitionStub(): void {
  delete (window as unknown as Record<string, unknown>).SpeechRecognition;
  FakeRecognition.instances = [];
}

/* ------------------------------ DictationBar ------------------------------ */

describe('DictationBar', () => {
  it('announces itself as a live status region with caption, wave, and stop', () => {
    render(
      <DictationBar
        interim="hello world"
        level={0.6}
        lowConfidence={false}
        languageLabel="English (India)"
        onStop={() => {}}
      />,
    );
    const bar = screen.getByTestId('dictation-bar');
    expect(bar).toHaveAttribute('role', 'status');
    expect(bar).toHaveAttribute('aria-live', 'polite');
    expect(bar).toHaveTextContent('hello world');
    expect(screen.getByTestId('dictation-stop')).toBeInTheDocument();
    expect(bar.querySelectorAll('.kv-composer-dictation-wave-bar')).toHaveLength(7);
  });

  it('shows the listening hint when nothing has been recognized yet', () => {
    render(
      <DictationBar
        interim=""
        level={0}
        lowConfidence={false}
        languageLabel="हिन्दी (भारत)"
        onStop={() => {}}
      />,
    );
    expect(screen.getByTestId('dictation-bar')).toHaveTextContent('Listening in हिन्दी (भारत)');
  });

  it('flags low-confidence segments for proofreading', () => {
    render(
      <DictationBar
        interim="text"
        level={0.2}
        lowConfidence
        languageLabel="English"
        onStop={() => {}}
      />,
    );
    expect(screen.getByTestId('dictation-bar')).toHaveTextContent('Check wording');
  });
});

/* ------------------------------ DictationButton ------------------------------ */

describe('DictationButton', () => {
  it('renders a disabled, crossed-out mic with a fallback tooltip when STT is unsupported', () => {
    render(<DictationButton listening={false} supported={false} onToggle={() => {}} />);
    const button = screen.getByTestId('dictation-button');
    expect(button).toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', 'Voice input not supported or blocked.');
    expect(button.querySelector('.lucide-mic-off')).not.toBeNull();
  });

  it('reflects listening state and calls back on toggle', () => {
    const onToggle = vi.fn();
    render(<DictationButton supported listening onToggle={onToggle} />);
    const button = screen.getByTestId('dictation-button');
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(button).toHaveAttribute('data-listening', 'true');
    expect(screen.getByRole('button', { name: 'Stop voice dictation' })).toBeInTheDocument();
    fireEvent.click(button);
    expect(onToggle).toHaveBeenCalledOnce();
  });

  it('shows a plain (not crossed-out) mic while listening', () => {
    render(<DictationButton supported listening onToggle={() => {}} />);
    const button = screen.getByTestId('dictation-button');
    expect(button.querySelector('.lucide-mic')).not.toBeNull();
    expect(button.querySelector('.lucide-mic-off')).toBeNull();
  });

  it('surfaces distinct error titles for permission failures', () => {
    render(
      <DictationButton supported listening={false} errorCode="permission" onToggle={() => {}} />,
    );
    const button = screen.getByTestId('dictation-button');
    const title = button.getAttribute('title') ?? '';
    expect(title).toMatch(/Microphone permission denied/);
    expect(title).toMatch(/allow mic access/);
    // A blocked mic disables the button instead of pretending it can retry.
    expect(button).toBeDisabled();
  });
});

/* ------------------------------ settings card ------------------------------ */

describe('DictationSettingsCard', () => {
  beforeEach(() => {
    dictationSettingsStore.resetForTests();
    window.localStorage.clear();
  });
  afterEach(() => {
    dictationSettingsStore.resetForTests();
  });

  it('renders the precision controls', () => {
    render(<DictationSettingsCard />);
    expect(screen.getByText('Voice dictation')).toBeInTheDocument();
    expect(screen.getByText('Recognition language')).toBeInTheDocument();
    expect(screen.getByText('Spoken commands')).toBeInTheDocument();
    expect(screen.getByText('Remove filler words')).toBeInTheDocument();
    expect(screen.getByText('Smart punctuation')).toBeInTheDocument();
    expect(screen.getByText('Confidence alerts')).toBeInTheDocument();
    expect(screen.getByLabelText('Add a dictionary term')).toBeInTheDocument();
  });

  it('toggles persist through the settings store', () => {
    render(<DictationSettingsCard />);
    fireEvent.click(screen.getByRole('switch', { name: 'Spoken commands' }));
    expect(dictationSettingsStore.get().commands).toBe(false);
    fireEvent.click(screen.getByRole('switch', { name: 'Smart punctuation' }));
    expect(dictationSettingsStore.get().autoPunctuation).toBe(true);
  });

  it('adds and removes custom vocabulary terms', () => {
    render(<DictationSettingsCard />);
    const input = screen.getByLabelText('Add a dictionary term');
    fireEvent.change(input, { target: { value: 'Kavora, kavora' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(dictationSettingsStore.get().dictionary).toEqual(['Kavora']);
    expect(screen.getByText('Kavora')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove Kavora' }));
    expect(dictationSettingsStore.get().dictionary).toEqual([]);
  });
});

/* ------------------------------ composer flow ------------------------------ */

describe('ComposerDock dictation flow', () => {
  const props = {
    streaming: false,
    onSend: vi.fn(() => true),
    onStop: vi.fn(),
    extended: false,
    onExtendedChange: vi.fn(),
  };

  beforeEach(() => {
    stubSpeechRecognition();
    dictationSettingsStore.resetForTests();
  });
  afterEach(() => {
    clearSpeechRecognitionStub();
    dictationSettingsStore.resetForTests();
  });

  it('dictates a faithful transcript into the composer draft', async () => {
    render(<ComposerDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }));

    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1));
    const recognition = FakeRecognition.instances[0];
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);

    // Interim caption appears live while speaking.
    (recognition.onresult as (event: unknown) => void)(
      resultEvent(0, [{ transcript: 'hello wor', confidence: 0.4, isFinal: false }]),
    );
    await waitFor(() => expect(screen.getByTestId('dictation-bar')).toHaveTextContent('hello wor'));

    // A finalized segment lands in the draft: fillers stripped, capitalized.
    (recognition.onresult as (event: unknown) => void)(
      resultEvent(0, [
        { transcript: 'um write the report period', confidence: 0.9, isFinal: true },
      ]),
    );
    const textarea = screen.getByLabelText('Message Kavora') as HTMLTextAreaElement;
    await waitFor(() => expect(textarea.value).toBe('Write the report.'));

    // Stop ends the session and removes the bar.
    fireEvent.click(screen.getByTestId('dictation-stop'));
    await waitFor(() => expect(screen.queryByTestId('dictation-bar')).not.toBeInTheDocument());
    expect(recognition.stopped).toBeGreaterThan(0);
  });

  it('reverts to the default UI and surfaces an error when recognition fails', async () => {
    render(<ComposerDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }));
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1));

    // Browser reports the mic is blocked while we are "listening".
    (FakeRecognition.instances[0].onerror as (event: unknown) => void)({ error: 'not-allowed' });

    // Bar gone, button back to the default (uncrossed) state with the
    // permission tooltip — never stuck on a fake "Listening".
    await waitFor(() => expect(screen.queryByTestId('dictation-bar')).not.toBeInTheDocument());
    const button = screen.getByTestId('dictation-button');
    expect(button).toHaveAttribute('data-listening', 'false');
    expect(button).toHaveAttribute('aria-pressed', 'false');
    expect(button.querySelector('.lucide-mic-off')).not.toBeNull();
    expect(button.getAttribute('title') ?? '').toMatch(/Microphone permission denied/);
    expect(button).toBeDisabled();
  });

  it('does not open a second microphone stream (level meter) on handheld devices', async () => {
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [] });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    document.documentElement.dataset.mobileViewport = 'true';
    try {
      render(<ComposerDock {...props} />);
      fireEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }));
      await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1));
      // On Android Chrome the meter's getUserMedia and the recognizer compete
      // for the one mic; the recognizer must get it exclusively.
      expect(getUserMedia).not.toHaveBeenCalled();
    } finally {
      delete document.documentElement.dataset.mobileViewport;
    }
  });

  it('runs the level meter alongside dictation on desktop', async () => {
    const getUserMedia = vi.fn().mockResolvedValue({ getTracks: () => [] });
    Object.defineProperty(navigator, 'mediaDevices', {
      value: { getUserMedia },
      configurable: true,
    });
    delete document.documentElement.dataset.mobileViewport;
    render(<ComposerDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }));
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1));
    await waitFor(() => expect(getUserMedia).toHaveBeenCalled());
  });

  it('restarting with the button begins a fresh session', async () => {
    render(<ComposerDock {...props} />);
    fireEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }));
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Stop voice dictation' }));
    await waitFor(() => expect(screen.queryByTestId('dictation-bar')).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Start voice dictation' }));
    await waitFor(() => expect(FakeRecognition.instances).toHaveLength(2));
  });

  it('ignores the browser-reserved Mod+Shift+M combination', async () => {
    render(<ComposerDock {...props} />);
    fireEvent.keyDown(window, { key: 'M', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'm', metaKey: true, shiftKey: true });
    await waitFor(() => expect(screen.getByLabelText('Message Kavora')).toBeInTheDocument());
    expect(FakeRecognition.instances).toHaveLength(0);
    expect(screen.queryByTestId('dictation-bar')).not.toBeInTheDocument();
  });
});
