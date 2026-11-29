'use client';

import {
  Atom,
  Compass,
  Dna,
  GitCompare,
  Globe,
  Image,
  Orbit,
  RotateCcw,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';

/**
 * Shared composer icon registry.
 *
 * Vector icon identifiers stay serialisable so the data layer can reference
 * them by name; the rail itself renders Lucide glyphs directly.
 */

export type ComposerColorMode = 'chat' | 'visual' | 'web' | 'deep' | 'fast';

/** Vector icon identifiers shared by the composer and the follow-up surfaces. */
export type ComposerIconName =
  | 'image'
  | 'globe'
  | 'compass'
  | 'zap'
  | 'refine'
  | 'undo'
  | 'orbit'
  | 'atom'
  | 'dna'
  | 'compare';

type LucideIcon = typeof Image;

/** Vector-icon registry so icon names stay serialisable in the data layer. */
export const COMPOSER_ICONS: Readonly<Record<ComposerIconName, LucideIcon>> = {
  image: Image,
  globe: Globe,
  compass: Compass,
  zap: Zap,
  refine: SlidersHorizontal,
  undo: RotateCcw,
  orbit: Orbit,
  atom: Atom,
  dna: Dna,
  compare: GitCompare,
};

/** Standard icon glyph at a light stroke — crisp at every density. */
const ICON_CLASSNAME = 'h-3.5 w-3.5';

export function ComposerIcon({
  name,
  className,
}: {
  name: ComposerIconName;
  className?: string;
}) {
  const Glyph = COMPOSER_ICONS[name];
  return (
    <Glyph
      className={className ?? ICON_CLASSNAME}
      strokeWidth={1.75}
      aria-hidden="true"
      focusable="false"
    />
  );
}
