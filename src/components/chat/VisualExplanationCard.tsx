'use client';

import { useCallback, useState } from 'react';
import { ExternalLink, ImageOff, ZoomIn } from 'lucide-react';
import { ImageLightbox, getImageSourceHost } from './ImageLightbox';

export interface VisualExplanationImage {
  src: string;
  alt?: string;
  title?: string;
  caption?: string;
  sourceUrl?: string;
}

/**
 * Allow only http(s) and safe raster data:image URLs. Everything else (javascript:, vbscript:, data:text/html,
 * …) is rejected so an unsafe `src` never reaches an <img>.
 */
export function isSafeImageUrl(src: unknown): src is string {
  if (typeof src !== 'string') return false;
  const url = src.trim();
  if (!url) return false;
  // Strip all whitespace/control characters so obfuscated schemes such as
  // "java\tscript:" or "  JaVaScRiPt:" cannot slip through.
  const probe = url.replace(/[\s\u0000-\u001f\u007f]/g, '').toLowerCase();
  if (
    probe.startsWith('javascript:') ||
    probe.startsWith('vbscript:') ||
    probe.startsWith('data:text/html')
  ) {
    return false;
  }
  if (/^https?:\/\//i.test(url)) {
    try {
      const parsed = new URL(url);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }
  if (/^data:image\/(?:png|jpe?g|gif|webp|avif)[;,]/i.test(url)) {
    return true;
  }
  return false;
}

const CARD_FRAME =
  'group relative my-4 w-full max-w-full overflow-hidden rounded-xl border border-indigo-500/25 bg-zinc-950/80 shadow-lg shadow-indigo-500/20 backdrop-blur-md';

export function VisualExplanationCard({
  src,
  alt,
  title,
  caption,
  sourceUrl,
  className,
  onExpand,
}: VisualExplanationImage & {
  className?: string;
  /** When provided, the parent owns the lightbox (gallery mode). */
  onExpand?: () => void;
}) {
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const captionText = caption ?? title ?? alt ?? '';
  const safe = isSafeImageUrl(src);
  const resolvedSource =
    sourceUrl && /^https?:\/\//i.test(sourceUrl) && isSafeImageUrl(sourceUrl)
      ? sourceUrl
      : safe && /^https?:\/\//i.test(src) ? src : undefined;
  const sourceHost = getImageSourceHost(resolvedSource);

  const openLightbox = () => {
    if (onExpand) {
      onExpand();
      return;
    }
    setLightboxOpen(true);
  };

  if (!safe) {
    return (
      <figure
        data-testid="visual-explanation-blocked"
        className={`${CARD_FRAME} ${className ?? ''}`}
      >
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <ImageOff className="size-6 text-zinc-400" aria-hidden="true" />
          <p className="text-sm text-zinc-300">
            Image blocked{captionText ? `: ${captionText}` : ''}
          </p>
        </div>
      </figure>
    );
  }

  if (failed) {
    return (
      <figure
        data-testid="visual-explanation-fallback"
        className={`${CARD_FRAME} ${className ?? ''}`}
      >
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <ImageOff className="size-6 text-zinc-400" aria-hidden="true" />
          <p className="text-sm text-zinc-300">
            Image unavailable{captionText ? `: ${captionText}` : ''}
          </p>
          {resolvedSource && (
            <a
              href={resolvedSource}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 text-xs text-indigo-300 underline-offset-4 hover:text-indigo-200 hover:underline"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              View source{sourceHost ? `: ${sourceHost}` : ''}
            </a>
          )}
        </div>
      </figure>
    );
  }

  return (
    <figure
      data-testid="visual-explanation-card"
      className={`${CARD_FRAME} ${className ?? ''}`}
    >
      <button
        type="button"
        onClick={openLightbox}
        aria-label={
          captionText ? `Expand image: ${captionText}` : 'Expand image'
        }
        className="relative block min-h-44 w-full cursor-zoom-in overflow-hidden rounded-xl focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-400"
      >
        {!loaded && (
          <span
            data-testid="visual-explanation-skeleton"
            aria-hidden="true"
            className="absolute inset-0 animate-pulse bg-gradient-to-br from-zinc-800 via-zinc-700 to-zinc-800"
          />
        )}
        <img
          src={src}
          alt={alt ?? captionText}
          title={title}
          loading="lazy"
          decoding="async"
          onLoad={() => setLoaded(true)}
          onError={() => setFailed(true)}
          className={`max-h-64 w-full rounded-xl object-cover transition-opacity duration-300 sm:max-h-96 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <span className="absolute top-3 right-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-3 py-1.5 text-xs font-medium text-white backdrop-blur-sm">
          <ZoomIn className="size-3.5" aria-hidden="true" />
          Click to expand
        </span>
      </button>

      {(captionText || sourceHost) && (
        <figcaption className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-3">
          {captionText && (
            <span className="min-w-0 flex-1 text-sm text-zinc-200">
              {captionText}
            </span>
          )}
          {sourceHost && (
            <a
              href={resolvedSource}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 text-xs text-zinc-400 underline-offset-4 hover:text-zinc-200 hover:underline"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              {sourceHost}
            </a>
          )}
        </figcaption>
      )}

      {!onExpand && (
        <ImageLightbox
          open={lightboxOpen}
          src={src}
          alt={alt}
          title={title}
          caption={captionText || undefined}
          sourceUrl={resolvedSource}
          onClose={() => setLightboxOpen(false)}
        />
      )}
    </figure>
  );
}

/** Shared lightbox state for a set of explanation photos. */
export function useVisualExplanationGallery(images: VisualExplanationImage[]) {
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const openAt = useCallback((index: number) => setActiveIndex(index), []);
  const close = useCallback(() => setActiveIndex(null), []);
  const step = useCallback(
    (direction: 1 | -1) => {
      setActiveIndex((current) => {
        if (current === null) return current;
        const next = current + direction;
        if (next < 0 || next >= images.length) return current;
        return next;
      });
    },
    [images.length],
  );
  const next = useCallback(() => step(1), [step]);
  const prev = useCallback(() => step(-1), [step]);
  const current = activeIndex !== null ? images[activeIndex] : undefined;
  return {
    activeIndex,
    current,
    openAt,
    close,
    next,
    prev,
    hasPrev: activeIndex !== null && activeIndex > 0,
    hasNext: activeIndex !== null && activeIndex < images.length - 1,
  };
}

/**
 * Horizontal multi-photo strip for explanations with several images.
 * Each photo opens the shared lightbox with prev/next navigation.
 */
export function VisualExplanationStrip({
  images,
  className,
}: {
  images: VisualExplanationImage[];
  className?: string;
}) {
  const gallery = useVisualExplanationGallery(images);

  if (images.length === 0) return null;
  if (images.length === 1) {
    const [only] = images;
    return <VisualExplanationCard {...only!} className={className} />;
  }

  return (
    <div
      data-testid="visual-explanation-strip"
      className={`my-4 w-full max-w-full ${className ?? ''}`}
    >
      <div className="flex snap-x snap-mandatory gap-3 overflow-x-auto pb-2">
        {images.map((image, index) => (
          <div
            key={`${image.src}-${index}`}
            className="w-[85%] shrink-0 snap-center sm:w-[60%]"
          >
            <VisualExplanationCard
              {...image}
              onExpand={() => gallery.openAt(index)}
            />
          </div>
        ))}
      </div>
      {gallery.current && (
        <ImageLightbox
          open
          src={gallery.current.src}
          alt={gallery.current.alt}
          title={gallery.current.title}
          caption={
            gallery.current.caption ??
            gallery.current.title ??
            gallery.current.alt
          }
          sourceUrl={gallery.current.sourceUrl}
          onClose={gallery.close}
          onPrev={gallery.prev}
          onNext={gallery.next}
          hasPrev={gallery.hasPrev}
          hasNext={gallery.hasNext}
        />
      )}
    </div>
  );
}
