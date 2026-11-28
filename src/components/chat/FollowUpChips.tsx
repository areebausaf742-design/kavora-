'use client';

import {
  FOLLOW_UP_CATEGORY_COLORS,
  VISUAL_STARTER_PROMPTS,
  type FollowUpCategory,
  type FollowUpSuggestion,
  type VisualStarterColor,
  type VisualStarterPrompt,
} from '@/lib/ai/follow-ups';

const FOLLOW_UP_STYLES: Readonly<Record<FollowUpCategory, string>> = {
  visual:
    'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-100 dark:hover:bg-amber-900/60',
  'deep-dive':
    'border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-100 dark:hover:bg-emerald-900/60',
  compare:
    'border-violet-300 bg-violet-50 text-violet-950 hover:bg-violet-100 dark:border-violet-800 dark:bg-violet-950/50 dark:text-violet-100 dark:hover:bg-violet-900/60',
  practical:
    'border-sky-300 bg-sky-50 text-sky-950 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-100 dark:hover:bg-sky-900/60',
};

const STARTER_STYLES: Readonly<Record<VisualStarterColor, string>> = {
  amber:
    'border-amber-300/80 bg-amber-50/80 hover:border-amber-400 hover:bg-amber-100 dark:border-amber-800 dark:bg-amber-950/40 dark:hover:bg-amber-900/60',
  emerald:
    'border-emerald-300/80 bg-emerald-50/80 hover:border-emerald-400 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:hover:bg-emerald-900/60',
  violet:
    'border-violet-300/80 bg-violet-50/80 hover:border-violet-400 hover:bg-violet-100 dark:border-violet-800 dark:bg-violet-950/40 dark:hover:bg-violet-900/60',
  sky: 'border-sky-300/80 bg-sky-50/80 hover:border-sky-400 hover:bg-sky-100 dark:border-sky-800 dark:bg-sky-950/40 dark:hover:bg-sky-900/60',
  rose: 'border-rose-300/80 bg-rose-50/80 hover:border-rose-400 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:hover:bg-rose-900/60',
  cyan: 'border-cyan-300/80 bg-cyan-50/80 hover:border-cyan-400 hover:bg-cyan-100 dark:border-cyan-800 dark:bg-cyan-950/40 dark:hover:bg-cyan-900/60',
};

export interface FollowUpChipsProps {
  suggestions?: readonly FollowUpSuggestion[];
  /** Defaults to the curated visual starters exported by the AI helper. */
  starterPrompts?: readonly VisualStarterPrompt[];
  onSelect: (prompt: string) => void;
}

/**
 * Touch-friendly follow-up pills and visual topic starter cards. Suggestions
 * remain usable as ordinary buttons for keyboard and assistive-technology users.
 */
export function FollowUpChips({
  suggestions = [],
  starterPrompts = VISUAL_STARTER_PROMPTS,
  onSelect,
}: FollowUpChipsProps) {
  if (suggestions.length === 0 && starterPrompts.length === 0) return null;

  return (
    <section
      aria-label="Follow-up prompts and visual topic starters"
      className="space-y-5"
    >
      {suggestions.length > 0 && (
        <div className="space-y-2">
          <h2 className="text-sm font-semibold text-foreground">Continue exploring</h2>
          <div className="flex flex-wrap gap-2" data-testid="follow-up-chip-list">
            {suggestions.map((suggestion) => {
              const color =
                suggestion.color ?? FOLLOW_UP_CATEGORY_COLORS[suggestion.category];
              const icon = suggestion.icon ?? CATEGORY_EMOJI[suggestion.category];
              return (
                <button
                  key={`${suggestion.category}-${suggestion.prompt}`}
                  type="button"
                  className={`inline-flex min-h-11 max-w-full touch-manipulation items-center gap-2 rounded-full border px-3.5 py-2 text-left text-sm font-medium leading-snug transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${FOLLOW_UP_STYLES[suggestion.category]}`}
                  data-category={suggestion.category}
                  data-color={color}
                  aria-label={`Ask: ${suggestion.prompt}`}
                  onClick={() => onSelect(suggestion.prompt)}
                >
                  <span aria-hidden="true" className="shrink-0 text-base">
                    {icon}
                  </span>
                  <span className="break-words">{suggestion.prompt}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {starterPrompts.length > 0 && (
        <div className="space-y-2.5">
          <h2 className="text-sm font-semibold text-foreground">Explore a topic visually</h2>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {starterPrompts.map((starter, index) => {
              const descriptionId = `visual-starter-prompt-${starter.id}-${index}`;
              return (
                <button
                  key={starter.id}
                  type="button"
                  className={`group flex min-h-32 touch-manipulation flex-col items-start gap-2 rounded-2xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring ${STARTER_STYLES[starter.color]}`}
                  data-domain={starter.domain}
                  aria-label={`Start: ${starter.label}`}
                  aria-describedby={descriptionId}
                  onClick={() => onSelect(starter.prompt)}
                >
                  <span className="flex items-center gap-2 font-semibold text-foreground">
                    <span aria-hidden="true" className="text-xl leading-none">
                      {starter.icon}
                    </span>
                    <span>{starter.label}</span>
                    <span
                      aria-hidden="true"
                      className="ml-auto text-sm opacity-60 transition-transform group-hover:translate-x-0.5"
                    >
                      ↗
                    </span>
                  </span>
                  <span
                    id={descriptionId}
                    className="text-sm leading-relaxed text-muted-foreground"
                  >
                    {starter.prompt}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

const CATEGORY_EMOJI: Readonly<Record<FollowUpCategory, string>> = {
  visual: '🪐',
  'deep-dive': '🚀',
  compare: '📊',
  practical: '🧭',
};
