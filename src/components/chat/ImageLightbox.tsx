'use client';

import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { ChevronLeft, ChevronRight, ExternalLink, X } from 'lucide-react';

export interface ImageLightboxProps {
  open: boolean;
  src: string;
  alt?: string;
  title?: string;
  caption?: string;
  sourceUrl?: string;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  hasPrev?: boolean;
  hasNext?: boolean;
}

/** Hostname for an http(s) image URL, or '' for data:/relative URLs. */
export function getImageSourceHost(url: string | undefined): string {
  if (!url) return '';
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/**
 * Fullscreen, accessible image zoom modal.
 * Closes on Escape, backdrop click, or the close button. Locks body scroll
 * while open and moves focus to the close button. Optional prev/next
 * navigation powers multi-photo galleries.
 */
export function ImageLightbox({
  open,
  src,
  alt,
  title,
  caption,
  sourceUrl,
  onClose,
  onPrev,
  onNext,
  hasPrev = false,
  hasNext = false,
}: ImageLightboxProps) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeHandler = useRef(onClose);
  useEffect(() => { closeHandler.current = onClose; }, [onClose]);
  const captionText = caption ?? title ?? alt ?? '';
  const label = captionText || 'Image preview';
  const sourceHost = getImageSourceHost(sourceUrl ?? src);

  useEffect(() => {
    if (!open) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        closeHandler.current();
      } else if (event.key === 'Tab') {
        const elements = dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href]');
        if (elements?.length) {
          const first = elements[0]!;
          const last = elements[elements.length - 1]!;
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
          else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
      } else if (event.key === 'ArrowLeft' && hasPrev && onPrev) {
        onPrev();
      } else if (event.key === 'ArrowRight' && hasNext && onNext) {
        onNext();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [open, onPrev, onNext, hasPrev, hasNext]);

  if (!open || !src) return null;

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={label}
      data-testid="image-lightbox"
      style={{ zIndex: 'var(--z-lightbox, 90)' }}
      className="fixed inset-0 z-50 flex flex-col items-center justify-center bg-black/90 p-4 backdrop-blur-sm"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <button
        ref={closeRef}
        type="button"
        onClick={onClose}
        aria-label="Close image preview"
        data-testid="image-lightbox-close"
        className="absolute top-4 right-4 z-10 inline-flex min-h-11 min-w-11 items-center justify-center rounded-full bg-[var(--elevated)] text-[var(--text)] transition-colors hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
      >
        <X className="size-5" aria-hidden="true" />
      </button>

      {hasPrev && onPrev && (
        <button
          type="button"
          onClick={onPrev}
          aria-label="Previous image"
          className="absolute top-1/2 left-4 z-10 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--elevated)] text-[var(--text)] transition-colors hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          <ChevronLeft className="size-5" aria-hidden="true" />
        </button>
      )}
      {hasNext && onNext && (
        <button
          type="button"
          onClick={onNext}
          aria-label="Next image"
          className="absolute top-1/2 right-4 z-10 inline-flex min-h-11 min-w-11 -translate-y-1/2 items-center justify-center rounded-full bg-[var(--elevated)] text-[var(--text)] transition-colors hover:bg-[var(--hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          <ChevronRight className="size-5" aria-hidden="true" />
        </button>
      )}

      <div className="flex min-h-0 w-full flex-1 items-center justify-center">
        <img
          src={src}
          alt={alt ?? captionText}
          title={title}
          className="max-h-full w-auto max-w-full rounded-lg object-contain"
          onClick={(event) => event.stopPropagation()}
        />
      </div>

      {(captionText || sourceHost) && (
        <div className="mt-4 flex max-w-full flex-col items-center gap-1 text-center">
          {captionText && (
            <p className="max-w-full text-sm text-[var(--text)]">{captionText}</p>
          )}
          {sourceHost && (
            <a
              href={sourceUrl ?? src}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 text-xs text-[var(--text-muted)] underline-offset-4 hover:text-[var(--text)] hover:underline"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              Source: {sourceHost}
            </a>
          )}
        </div>
      )}
    </div>,
    document.body,
  );
}
