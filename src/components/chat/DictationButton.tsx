'use client';

import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Mic, MicOff } from 'lucide-react';
import { toast } from 'sonner';

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
}

interface SpeechRecognitionLike extends EventTarget {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;

function getSpeechRecognition(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}

export interface DictationButtonProps {
  disabled?: boolean;
  onTranscript: (text: string) => void;
}

export const DictationButton = memo(function DictationButton({
  disabled = false,
  onTranscript,
}: DictationButtonProps) {
  const [listening, setListening] = useState(false);
  const [supported, setSupported] = useState(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const onTranscriptRef = useRef(onTranscript);
  onTranscriptRef.current = onTranscript;

  useEffect(() => {
    setSupported(getSpeechRecognition() !== null);
    return () => {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
    };
  }, []);

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
    recognitionRef.current = null;
    setListening(false);
  }, []);

  const toggle = useCallback(() => {
    if (listening) {
      stopListening();
      return;
    }

    const Ctor = getSpeechRecognition();
    if (!Ctor) {
      toast.error('Voice dictation is not supported in this browser.');
      return;
    }

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = false;
    recognition.lang = typeof navigator !== 'undefined' ? navigator.language || 'en-US' : 'en-US';

    recognition.onresult = (event: SpeechRecognitionEventLike) => {
      let finalChunk = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result?.isFinal && result[0]?.transcript) {
          finalChunk += result[0].transcript;
        }
      }
      const cleaned = finalChunk.trim();
      if (cleaned) {
        onTranscriptRef.current(cleaned);
      }
    };

    recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        toast.error('Microphone permission denied.');
      } else if (event.error !== 'aborted' && event.error !== 'no-speech') {
        toast.error(`Voice dictation error: ${event.error}`);
      }
      setListening(false);
      recognitionRef.current = null;
    };

    recognition.onend = () => {
      setListening(false);
      recognitionRef.current = null;
    };

    try {
      recognitionRef.current = recognition;
      recognition.start();
      setListening(true);
    } catch {
      recognitionRef.current = null;
      setListening(false);
      toast.error('Could not start voice dictation.');
    }
  }, [listening, stopListening]);

  if (!supported) return null;

  return (
    <button
      type="button"
      className={`kv-composer-icon-btn ${listening ? 'text-[var(--danger)] animate-pulse' : ''}`}
      aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
      title={listening ? 'Stop voice dictation' : 'Dictate by voice'}
      aria-pressed={listening}
      data-testid="dictation-button"
      disabled={disabled}
      onClick={toggle}
    >
      {listening ? (
        <MicOff className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      ) : (
        <Mic className="h-4 w-4" strokeWidth={1.75} aria-hidden="true" focusable="false" />
      )}
    </button>
  );
});
