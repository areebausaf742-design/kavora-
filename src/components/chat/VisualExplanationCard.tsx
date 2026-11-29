'use client';

import { useCallback, useState } from 'react';
import { ExternalLink, ImageOff, Maximize2 } from 'lucide-react';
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

/**
 * Diagram-like images (SVG, chart, schematic) need contain fitting so lines
 * and labels stay legible instead of being cropped by cover fitting.
 */
export function isDiagramImage(
  src: string,
  alt?: string,
  title?: string,
): boolean {
  const haystack = `${src} ${alt ?? ''} ${title ?? ''}`.toLowerCase();
  if (haystack.includes('.svg')) return true;
  return (
    haystack.includes('diagram') ||
    haystack.includes('chart') ||
    haystack.includes('schematic') ||
    haystack.includes('flowchart') ||
    haystack.includes('graph') ||
    haystack.includes('plot')
  );
}

const IMAGE_FRAME_CLASSES =
  'relative block w-full cursor-zoom-in overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text)]';

export function VisualExplanationCard({
  src,
  alt,
  title,
  caption,
  sourceUrl,
  className,
  onExpand,
  variant = 'hero',
}: VisualExplanationImage & {
  className?: string;
  /** When provided, the parent owns the lightbox (gallery mode). */
  onExpand?: () => void;
  /** Hero reserves the wide frame; grid items use the compact frame. */
  variant?: 'hero' | 'grid';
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
  const diagram = isDiagramImage(src, alt, title);
  const aspectClass = variant === 'grid' ? 'aspect-4/3' : 'aspect-video';
  const imageFitClass = diagram ? 'object-contain p-3' : 'object-cover';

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
        className={`group relative my-4 w-full max-w-full overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] ${className ?? ''}`}
      >
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <ImageOff className="size-6 text-[var(--text-muted)]" aria-hidden="true" />
          <p className="text-sm text-[var(--text)]">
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
        className={`group relative my-4 w-full max-w-full overflow-hidden rounded-2xl border border-[var(--hairline)] bg-[var(--surface)] ${className ?? ''}`}
      >
        <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
          <ImageOff className="size-6 text-[var(--text-muted)]" aria-hidden="true" />
          <p className="text-sm text-[var(--text)]">
            Image unavailable{captionText ? `: ${captionText}` : ''}
          </p>
          {resolvedSource && (
            <a
              href={resolvedSource}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-11 items-center gap-1.5 text-xs text-[var(--text)] underline-offset-4 hover:underline"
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
      className={`group relative my-4 w-full max-w-full ${className ?? ''}`}
    >
      <button
        type="button"
        onClick={openLightbox}
        aria-label={
          captionText ? `Expand image: ${captionText}` : 'Expand image'
        }
        className={`${IMAGE_FRAME_CLASSES} ${aspectClass}`}
      >
        {!loaded && (
          <span
            data-testid="visual-explanation-skeleton"
            aria-hidden="true"
            className="absolute inset-0 animate-pulse bg-[var(--elevated)]"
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
          className={`h-full w-full ${imageFitClass} transition-opacity duration-300 ${
            loaded ? 'opacity-100' : 'opacity-0'
          }`}
        />
        <span
          aria-hidden="true"
          data-testid="visual-explanation-expand-badge"
          className="absolute top-3 right-3 inline-flex h-8 w-8 items-center justify-center rounded-full bg-[var(--elevated)] text-[var(--text)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
        >
          <Maximize2 className="size-4" aria-hidden="true" />
        </span>
      </button>

      {(captionText || sourceHost) && (
        <figcaption className="mt-2 flex items-center justify-between gap-2 text-xs text-[var(--text-muted)]">
          {captionText && (
            <span className="min-w-0 flex-1">{captionText}</span>
          )}
          {sourceHost && (
            <a
              href={resolvedSource}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-6 shrink-0 items-center gap-1 underline-offset-4 hover:text-[var(--text)] hover:underline"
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
 * Multi-photo gallery: the first photo uses the wide hero frame and the
 * remaining photos share a two-column grid with compact frames. Each photo
 * opens the shared lightbox with prev/next navigation.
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

  const [first, ...rest] = images;

  return (
    <div
      data-testid="visual-explanation-strip"
      className={`my-4 w-full max-w-full ${className ?? ''}`}
    >
      {first && (
        <VisualExplanationCard {...first} onExpand={() => gallery.openAt(0)} />
      )}
      <div className="grid grid-cols-2 gap-2">
        {rest.map((image, index) => (
          <VisualExplanationCard
            key={`${image.src}-${index + 1}`}
            {...image}
            variant="grid"
            onExpand={() => gallery.openAt(index + 1)}
          />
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
