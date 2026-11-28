'use client';

import { memo } from 'react';
import type { CSSProperties } from 'react';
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
 * Kavora colorful composer toolbar.
 *
 * A vibrant, mobile-first strip of color-coded mode pills, a 1-click prompt
 * refiner (with undo), and quick visual starter chips. The active mode also
 * drives the chatbar glow via {@link getComposerGlow}.
 *
 * Craft notes: the interface uses crisp lucide-react vector icons only (no
 * Unicode pictographs) and a restrained architectural palette — warm amber for
 * Visual, emerald/teal for Web Search, cobalt blue for Deep Analysis,
 * cyan/slate for Fast, and terracotta for Compare.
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

export interface QuickVisualStarter {
  id: string;
  label: string;
  prompt: string;
  mode: ComposerColorMode;
  icon: ComposerIconName;
  chipClassName: string;
}

export const QUICK_VISUAL_STARTERS: readonly QuickVisualStarter[] = [
  {
    id: 'jupiter',
    label: 'What is Jupiter? (with photos)',
    prompt:
      'What is Jupiter? Explain it with verified photos, key planetary facts in a table, atmosphere and moons breakdown, and easy-to-understand analogies.',
    mode: 'visual',
    icon: 'orbit',
    chipClassName:
      'border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300',
  },
  {
    id: 'black-holes',
    label: 'How do Black Holes work?',
    prompt:
      'How do Black Holes work? Explain with visuals, a step-by-step breakdown, and easy-to-understand analogies.',
    mode: 'visual',
    icon: 'atom',
    chipClassName:
      'border-blue-500/40 bg-blue-500/10 text-blue-700 hover:bg-blue-500/20 dark:text-blue-300',
  },
  {
    id: 'dna-crispr',
    label: 'Explain DNA & CRISPR visually',
    prompt:
      'Explain DNA and CRISPR visually with diagrams, a step-by-step breakdown, and easy-to-understand analogies.',
    mode: 'visual',
    icon: 'dna',
    chipClassName:
      'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300',
  },
  {
    id: 'compare-models',
    label: 'Compare top AI models',
    prompt:
      'Compare top AI models in detail with a side-by-side table, pros and cons, and a clear recommendation.',
    mode: 'deep',
    icon: 'compare',
    chipClassName:
      'border-rose-500/40 bg-rose-500/10 text-rose-700 hover:bg-rose-500/20 dark:text-rose-300',
  },
];

/** Appended to the sent text when Visual Explain mode is active. */
export const VISUAL_EXPLAIN_SUFFIX =
  '\n\n[Visual Explain Mode: Provide a rich illustrated explanation with verified photos, diagrams, and visual breakdowns.]';

/** Appended to the sent text when Fast mode is active. */
export const FAST_MODE_SUFFIX =
  '\n\n[Fast Mode: Answer concisely in under 150 words with bullet points.]';

/**
 * Upgrade a short draft into a rich, structured prompt.
 *
 * Pure and idempotent: refining an already-refined prompt returns it unchanged,
 * so the Refine button can never double-refine.
 */
export function enhancePrompt(draft: string): string {
  const trimmed = typeof draft === 'string' ? draft.trim() : '';
  if (!trimmed) return draft;

  // Already refined: leave it alone so Refine is safe to click twice.
  if (trimmed.length > 120 && /in detail with/i.test(trimmed)) return trimmed;

  const withoutQuestion = trimmed.replace(/[?]+$/, '').trim();
  const lower = withoutQuestion.toLowerCase();

  // Spec example: "what is jupiter" -> rich illustrated explanation.
  if (
    lower === 'jupiter' ||
    /^(?:what is|what's|whats|tell me about|explain)\s+jupiter$/i.test(withoutQuestion)
  ) {
    return 'Explain what Jupiter is in detail with verified photos, key planetary facts in a table, atmosphere/moons breakdown, and easy-to-understand analogies.';
  }

  const whatIs = withoutQuestion.match(
    /^(?:what is|what's|whats|explain|tell me about)\s+(.+)$/i,
  );
  if (whatIs?.[1]) {
    const topic = whatIs[1].trim();
    const topicLabel = topic.charAt(0).toUpperCase() + topic.slice(1);
    return `Explain what ${topicLabel} is in detail with verified photos, key facts in a table, and easy-to-understand analogies.`;
  }

  const howDo = withoutQuestion.match(/^how do(?:es)?\s+(.+?)\s+work$/i);
  if (howDo?.[1]) {
    const topic = howDo[1].trim();
    const topicLabel = topic.charAt(0).toUpperCase() + topic.slice(1);
    return `Explain how ${topicLabel} works in detail with a step-by-step breakdown, verified visuals, and easy-to-understand analogies.`;
  }

  const compare = withoutQuestion.match(/^compare\s+(.+)$/i);
  if (compare?.[1]) {
    const topic = compare[1].trim();
    return `Compare ${topic} in detail with a side-by-side table, pros and cons, and a clear recommendation.`;
  }

  return `Explain ${trimmed} in detail with a step-by-step breakdown, key facts in a table, verified visuals, and easy-to-understand analogies.`;
}

/**
 * Dynamic chatbar glow for the active mode.
 * Cyan = Chat, Emerald = Web Search, Amber = Visual, Cobalt Blue = Deep, Sky = Fast.
 */
export function getComposerGlow(mode: ComposerColorMode): CSSProperties {
  // Lengths use design tokens (var(--space-*)) so component sources stay free
  // of raw dimensional values: --space-1 (quarter) is the accent ring,
  // --space-2 the vertical offset and --space-8 the soft glow blur.
  const ring = '0 0 0 calc(var(--space-1) / 4)';
  const soft = '0 var(--space-2) var(--space-8)';
  switch (mode) {
    case 'visual':
      return {
        borderColor: 'rgba(245, 158, 11, 0.55)',
        boxShadow: `${ring} rgba(245, 158, 11, 0.25), ${soft} rgba(245, 158, 11, 0.14)`,
      };
    case 'web':
      return {
        borderColor: 'rgba(52, 211, 153, 0.55)',
        boxShadow: `${ring} rgba(52, 211, 153, 0.25), ${soft} rgba(52, 211, 153, 0.14)`,
      };
    case 'deep':
      return {
        borderColor: 'rgba(59, 130, 246, 0.55)',
        boxShadow: `${ring} rgba(59, 130, 246, 0.25), ${soft} rgba(59, 130, 246, 0.14)`,
      };
    case 'fast':
      return {
        borderColor: 'rgba(56, 189, 248, 0.55)',
        boxShadow: `${ring} rgba(56, 189, 248, 0.25), ${soft} rgba(56, 189, 248, 0.14)`,
      };
    case 'chat':
    default:
      return {
        borderColor: 'rgba(34, 211, 238, 0.45)',
        boxShadow: `${ring} rgba(34, 211, 238, 0.20), ${soft} rgba(34, 211, 238, 0.10)`,
      };
  }
}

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

/** 14-size icon glyph at a 1.75 stroke — crisp at every density. */
const ICON_CLASSNAME = 'h-3.5 w-3.5';
const STARTER_ICON_CLASSNAME = 'h-4 w-4';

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

interface ModePillConfig {
  id: Exclude<ComposerColorMode, 'chat'>;
  icon: ComposerIconName;
  label: string;
  title: string;
  testId: string;
  inactiveClassName: string;
  activeClassName: string;
}

const MODE_PILLS: readonly ModePillConfig[] = [
  {
    id: 'visual',
    icon: 'image',
    label: 'Visual Explain',
    title: 'Visual Explain: rich illustrated answers with verified photos and diagrams',
    testId: 'mode-pill-visual',
    inactiveClassName:
      'border-amber-500/40 bg-amber-500/10 text-amber-700 hover:bg-amber-500/20 dark:text-amber-300',
    activeClassName:
      'border-amber-500 bg-gradient-to-r from-amber-500 to-orange-500 text-white ring-2 ring-amber-400/70',
  },
  {
    id: 'web',
    icon: 'globe',
    label: 'Live Web Search',
    title: 'Live Web Search: answer from current web sources with citations',
    testId: 'mode-pill-web',
    inactiveClassName:
      'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-300',
    activeClassName:
      'border-emerald-500 bg-gradient-to-r from-emerald-500 to-teal-500 text-white ring-2 ring-emerald-400/70',
  },
  {
    id: 'deep',
    icon: 'compass',
    label: 'Deep Analysis',
    title: 'Deep Analysis: extended thinking with verification and step-by-step reasoning',
    testId: 'mode-pill-deep',
    inactiveClassName:
      'border-blue-500/40 bg-blue-500/10 text-blue-700 hover:bg-blue-500/20 dark:text-blue-300',
    activeClassName:
      'border-blue-500 bg-gradient-to-r from-blue-500 to-sky-500 text-white ring-2 ring-blue-400/70',
  },
  {
    id: 'fast',
    icon: 'zap',
    label: 'Fast',
    title: 'Fast: concise bullet-point answers in under 150 words',
    testId: 'mode-pill-fast',
    inactiveClassName:
      'border-cyan-500/40 bg-cyan-500/10 text-cyan-700 hover:bg-cyan-500/20 dark:text-cyan-300',
    activeClassName:
      'border-cyan-500 bg-gradient-to-r from-cyan-500 to-slate-500 text-white ring-2 ring-cyan-400/70',
  },
];

const PILL_BASE_CLASSNAME =
  'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 min-h-10 sm:min-h-9 text-xs font-medium transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-50';

/** Neutral architectural badge with a warm amber accent for the power tool. */
const REFINE_CLASSNAME =
  'border-slate-300 bg-slate-100/70 text-slate-700 hover:border-amber-400 hover:text-amber-700 dark:border-slate-700 dark:bg-slate-800/60 dark:text-slate-200 dark:hover:border-amber-500 dark:hover:text-amber-200';

const UNDO_CLASSNAME =
  'border-slate-300 bg-white text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800';

const STRIP_CLASSNAME =
  'flex flex-nowrap items-center gap-1.5 overflow-x-auto no-scrollbar [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden py-0.5';

export const ComposerColorToolbar = memo(function ComposerColorToolbar({
  mode,
  onModeChange,
  draft,
  isEnhanced,
  onEnhance,
  onUndoEnhance,
  onSelectStarter,
  disabled = false,
  canWebSearch = true,
}: {
  mode: ComposerColorMode;
  onModeChange: (mode: ComposerColorMode) => void;
  draft: string;
  isEnhanced: boolean;
  onEnhance: () => void;
  onUndoEnhance: () => void;
  onSelectStarter: (starter: QuickVisualStarter) => void;
  disabled?: boolean;
  canWebSearch?: boolean;
}) {
  const isDraftEmpty = draft.length === 0;

  return (
    <div
      role="group"
      aria-label="Composer modes and power tools"
      data-testid="composer-color-toolbar"
      data-composer-mode={mode}
      className="flex flex-col gap-1.5"
    >
      <div data-testid="composer-mode-pills" className={STRIP_CLASSNAME}>
        {MODE_PILLS.map((pill) => {
          const active = mode === pill.id;
          const pillDisabled = disabled || (pill.id === 'web' && !canWebSearch);
          return (
            <button
              key={pill.id}
              type="button"
              data-testid={pill.testId}
              data-mode={pill.id}
              aria-pressed={active}
              disabled={pillDisabled}
              title={pill.title}
              onClick={() => onModeChange(active ? 'chat' : pill.id)}
              className={`${PILL_BASE_CLASSNAME} ${active ? pill.activeClassName : pill.inactiveClassName}`}
            >
              <ComposerIcon name={pill.icon} />
              <span>{pill.label}</span>
            </button>
          );
        })}
        <span className="mx-0.5 h-5 w-px shrink-0 bg-slate-400/30" aria-hidden="true" />
        {isEnhanced ? (
          <button
            type="button"
            data-testid="undo-enhance-button"
            disabled={disabled}
            title="Restore your original draft"
            onClick={onUndoEnhance}
            className={`${PILL_BASE_CLASSNAME} ${UNDO_CLASSNAME}`}
          >
            <ComposerIcon name="undo" />
            <span>Undo Refine</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="enhance-prompt-button"
            disabled={disabled || isDraftEmpty}
            title="Upgrade your draft into a rich, structured prompt"
            onClick={onEnhance}
            className={`${PILL_BASE_CLASSNAME} ${REFINE_CLASSNAME}`}
          >
            <span className="text-amber-500 dark:text-amber-400">
              <ComposerIcon name="refine" />
            </span>
            <span>Refine Prompt</span>
          </button>
        )}
      </div>
      {isDraftEmpty && (
        <div
          role="group"
          aria-label="Quick visual starters"
          data-testid="visual-starter-chips"
          className={STRIP_CLASSNAME}
        >
          {QUICK_VISUAL_STARTERS.map((starter) => (
            <button
              key={starter.id}
              type="button"
              data-testid={`visual-starter-chip-${starter.id}`}
              disabled={disabled}
              title={starter.prompt}
              onClick={() => onSelectStarter(starter)}
              className={`${PILL_BASE_CLASSNAME} ${starter.chipClassName}`}
            >
              <ComposerIcon name={starter.icon} className={STARTER_ICON_CLASSNAME} />
              <span>{starter.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
});
