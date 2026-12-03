import { ArrowUpRight, CalendarRange, Microscope, Network, PenLine } from 'lucide-react';

export interface StarterPrompt {
  title: string;
  description: string;
  prompt: string;
  extended?: boolean;
  webSearch?: boolean;
  deepResearch?: boolean;
}

export const STARTER_PROMPTS: ReadonlyArray<StarterPrompt & { icon: typeof Microscope }> = [
  {
    title: 'Research what is next',
    description: 'Explore how solid-state batteries could change electric vehicles.',
    prompt:
      'Research how solid-state batteries could change electric vehicles. Compare the most credible claims, current limitations, and realistic timelines.',
    icon: Microscope,
    deepResearch: true,
  },
  {
    title: 'Build a launch plan',
    description: 'Create a focused 30-day plan for a bootstrapped software product.',
    prompt:
      'Create a practical 30-day launch plan for a bootstrapped software product. Prioritize the work, define weekly outcomes, and include the biggest risks.',
    icon: CalendarRange,
    extended: true,
  },
  {
    title: 'Shape a clear brief',
    description: 'Turn a mobile mindfulness app idea into a persuasive project brief.',
    prompt:
      'Write a crisp project brief for a mobile mindfulness app. Include the audience, problem, product principles, core workflow, and measures of success.',
    icon: PenLine,
    extended: true,
  },
  {
    title: 'Make a complex idea click',
    description: 'Understand how neural networks learn through one strong mental model.',
    prompt:
      'Explain how neural networks learn using one strong analogy. Then show where the analogy breaks down and give me a simple worked example.',
    icon: Network,
    extended: true,
  },
];

export function StarterPrompts({
  onSelect,
  disabled = false,
}: {
  onSelect: (starter: StarterPrompt) => void;
  disabled?: boolean;
}) {
  return (
    <section className="kv-starters" aria-label="Starter prompts">
      <div className="kv-starter-grid">
        {STARTER_PROMPTS.map((starter) => {
          const Icon = starter.icon;
          return (
            <button
              key={starter.title}
              type="button"
              className="kv-starter"
              aria-label={starter.prompt}
              disabled={disabled}
              onClick={() => onSelect(starter)}
            >
              <span className="kv-starter-icon" aria-hidden="true">
                <Icon />
              </span>
              <span className="kv-starter-copy">
                <span className="kv-starter-title">{starter.title}</span>
                <span className="kv-starter-description">{starter.description}</span>
              </span>
              <ArrowUpRight className="kv-starter-arrow" aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
