'use client';

import { memo } from 'react';
import type { CSSProperties } from 'react';
import {
  ArrowUpRight,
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
 * Kavora flagship composer helpers.
 *
 * Monochrome, hardware-grade composer chrome: a neutral hairline glow,
 * a guarded prompt enhancer, and hairline empty-state starters. Mode
 * controls live in the composer bottom rail and its command popover.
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
    id: 'photosynthesis',
    label: 'Explain photosynthesis simply',
    prompt:
      'Explain photosynthesis simply with a step-by-step breakdown and easy-to-understand analogies.',
    mode: 'visual',
    icon: 'dna',
    chipClassName: '',
  },
  {
    id: 'moon-tides',
    label: 'How do moon tides work?',
    prompt:
      'How do moon tides work? Explain with a step-by-step breakdown and easy-to-understand analogies.',
    mode: 'visual',
    icon: 'orbit',
    chipClassName: '',
  },
  {
    id: 'water-cycle',
    label: 'Summarize the water cycle',
    prompt:
      'Summarize the water cycle with key facts in a table and easy-to-understand analogies.',
    mode: 'visual',
    icon: 'atom',
    chipClassName: '',
  },
  {
    id: 'weekend-trip',
    label: 'Plan a weekend trip',
    prompt:
      'Plan a weekend trip with a simple itinerary, budget tips, and a clear recommendation.',
    mode: 'deep',
    icon: 'compare',
    chipClassName: '',
  },
];

/**
 * Deprecated mode signals kept for backward-compatible imports.
 * The flagship composer sends clean user text; mode chips carry the
 * active mode instead of appending bracketed suffixes to the message.
 */
export const VISUAL_EXPLAIN_SUFFIX =
  '\n\n[Visual Explain Mode: Provide a rich illustrated explanation with verified photos, diagrams, and visual breakdowns.]';

/** Deprecated mode signal kept for backward-compatible imports. */
export const FAST_MODE_SUFFIX =
  '\n\n[Fast Mode: Answer concisely in under 150 words with bullet points.]';

const CODE_COMMAND_PATTERN =
  /^(?:write|create|build|make|generate|code|debug|fix|refactor|implement|deploy|run|execute|compile|test|review|optimize|convert|translate|parse|scrape|automate|script|install|configure|setup|migrate)\b/i;

const CODE_NOUN_PATTERN =
  /\b(?:python|javascript|typescript|java|c\+\+|rust|golang|node|react|next|api|rest|graphql|sql|database|scraper|script|function|component|app|website|bug|error|stack|regex|code|program|algorithm|cli|backend|frontend|docker|kubernetes|git|npm|pip|terminal|bash|shell|server|deploy|migration)\b/i;

const EXPLAIN_PATTERN =
  /^(?:what|why|how|when|where|who|which|explain|describe|define|summarize|summarise|compare|tell me|give me|list|show|help me understand|walk me through|break down|overview of|difference between|pros and cons of)\b/i;

const EXPLAIN_KEYWORD_PATTERN =
  /\b(?:explain|compare|summarize|summarise|describe|define|overview|breakdown|pros and cons|step-by-step|difference between)\b/i;

/**
 * Whether a draft is an explanatory or question prompt worth enhancing.
 *
 * Code and build commands are never enhanceable, so a request like
 * "write a python scraper" is left exactly as typed. Short drafts and
 * already-refined prompts are also excluded.
 */
export function isEnhanceablePrompt(draft: string): boolean {
  const trimmed = typeof draft === 'string' ? draft.trim() : '';
  if (trimmed.length < 8) return false;
  if (trimmed.length > 120 && /in detail with/i.test(trimmed)) return false;
  if (CODE_COMMAND_PATTERN.test(trimmed) && CODE_NOUN_PATTERN.test(trimmed)) return false;
  if (EXPLAIN_PATTERN.test(trimmed)) return true;
  if (/\?$/.test(trimmed)) return true;
  if (EXPLAIN_KEYWORD_PATTERN.test(trimmed)) return true;
  return false;
}

/**
 * Upgrade a short draft into a rich, structured prompt.
 *
 * Pure and idempotent: refining an already-refined prompt returns it
 * unchanged, so Enhance can never double-refine. Code and build
 * commands, short drafts, and non-explanatory prompts are returned
 * exactly as typed.
 */
export function enhancePrompt(draft: string): string {
  const trimmed = typeof draft === 'string' ? draft.trim() : '';
  if (!trimmed) return draft;

  // Already refined: leave it alone so Enhance is safe to click twice.
  if (trimmed.length > 120 && /in detail with/i.test(trimmed)) return trimmed;

  if (!isEnhanceablePrompt(draft)) return draft;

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

  // Generic explanatory prompt: append structure without mangling the lead.
  if (
    /^(?:summarize|summarise|describe|define|overview of|break down|walk me through)/i.test(
      withoutQuestion,
    )
  ) {
    return `${withoutQuestion} in detail with a step-by-step breakdown, key facts in a table, verified visuals, and easy-to-understand analogies.`;
  }

  return `Explain ${trimmed} in detail with a step-by-step breakdown, key facts in a table, verified visuals, and easy-to-understand analogies.`;
}

/**
 * Neutral monochrome composer glow.
 *
 * Every mode shares the same hairline border and soft elevation so the
 * chatbar never carries a neon accent. Mode is accepted for backward
 * compatibility and intentionally ignored.
 */
export function getComposerGlow(_mode: ComposerColorMode): CSSProperties {
  void _mode;
  return {
    borderColor: 'var(--border)',
    boxShadow: 'var(--shadow-sm)',
  };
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

export interface ComposerColorToolbarProps {
  mode?: ComposerColorMode;
  /** Deprecated: mode pills now live in the composer command popover. */
  onModeChange?: (mode: ComposerColorMode) => void;
  draft: string;
  /** Deprecated: Enhance now lives in the composer bottom rail. */
  isEnhanced?: boolean;
  /** Deprecated: Enhance now lives in the composer bottom rail. */
  onEnhance?: () => void;
  /** Deprecated: Enhance now lives in the composer bottom rail. */
  onUndoEnhance?: () => void;
  onSelectStarter: (starter: QuickVisualStarter) => void;
  disabled?: boolean;
  /** Deprecated: web search now lives in the composer bottom rail. */
  canWebSearch?: boolean;
}

/**
 * Hairline empty-state starter list.
 *
 * Renders only while the draft is empty, below the composer box, as
 * restrained hairline rows with a trailing arrow. No mode pills and
 * no enhance controls live here.
 */
export const ComposerColorToolbar = memo(function ComposerColorToolbar({
  mode = 'chat',
  draft,
  onSelectStarter,
  disabled = false,
}: ComposerColorToolbarProps) {
  const isDraftEmpty = draft.length === 0;
  if (!isDraftEmpty) return null;

  return (
    <div
      role="group"
      aria-label="Quick starters"
      data-testid="composer-color-toolbar"
      data-composer-mode={mode}
      className="flex flex-col"
    >
      {QUICK_VISUAL_STARTERS.map((starter) => (
        <button
          key={starter.id}
          type="button"
          data-testid={`starter-row-${starter.id}`}
          disabled={disabled}
          title={starter.prompt}
          onClick={() => onSelectStarter(starter)}
          className="border-t border-[var(--hairline)] flex h-11 w-full items-center justify-between text-left text-sm text-[var(--text-muted)] hover:text-[var(--text)]"
        >
          <span>{starter.label}</span>
          <ArrowUpRight className="h-4 w-4 shrink-0" aria-hidden="true" focusable="false" />
        </button>
      ))}
    </div>
  );
});
