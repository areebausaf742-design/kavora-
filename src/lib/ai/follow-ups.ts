export type FollowUpCategory = 'visual' | 'deep-dive' | 'compare' | 'practical';

export type FollowUpColor = 'amber' | 'emerald' | 'blue' | 'sky';

/**
 * Vector icon identifiers for the follow-up and starter surfaces. The UI layer
 * resolves these to lucide-react glyphs so this module stays React-free and
 * free of Unicode pictographs.
 */
export type FollowUpIconName =
  | 'image'
  | 'globe'
  | 'compass'
  | 'layers'
  | 'orbit'
  | 'atom'
  | 'dna'
  | 'compare'
  | 'scroll'
  | 'binary';

export const FOLLOW_UP_CATEGORY_COLORS: Readonly<Record<FollowUpCategory, FollowUpColor>> = {
  visual: 'amber',
  'deep-dive': 'emerald',
  compare: 'blue',
  practical: 'sky',
};

export const FOLLOW_UP_CATEGORY_ICONS: Readonly<Record<FollowUpCategory, FollowUpIconName>> = {
  visual: 'image',
  'deep-dive': 'compass',
  compare: 'compare',
  practical: 'layers',
};

export interface FollowUpSuggestion {
  prompt: string;
  category: FollowUpCategory;
  /** A vector icon marker for display; callers may omit it for custom suggestions. */
  icon?: FollowUpIconName;
  /** The generated suggestions always include the category's color accent. */
  color?: FollowUpColor;
}

export type VisualStarterDomain = 'space' | 'science' | 'history' | 'technology' | 'coding';
export type VisualStarterColor = FollowUpColor | 'rose' | 'cyan';

export interface VisualStarterPrompt {
  id: string;
  domain: VisualStarterDomain;
  icon: FollowUpIconName;
  color: VisualStarterColor;
  label: string;
  prompt: string;
}

/**
 * Ready-to-send prompts that make it easy to explore a topic through a visual,
 * structured answer. Keep the label compact for cards; the prompt is the full
 * instruction sent to the assistant when a card is selected.
 */
export const VISUAL_STARTER_PROMPTS: readonly VisualStarterPrompt[] = [
  {
    id: 'solar-system-field-guide',
    domain: 'space',
    icon: 'orbit',
    color: 'amber',
    label: 'Explore the Solar System',
    prompt:
      'Create a richly illustrated field guide to the Solar System: compare all eight planets by size, atmosphere, moons, and one surprising fact, then finish with a clearly labeled orbital map.',
  },
  {
    id: 'crispr-visual-guide',
    domain: 'science',
    icon: 'dna',
    color: 'emerald',
    label: 'See CRISPR, step by step',
    prompt:
      'Visually explain how CRISPR gene editing works with a step-by-step diagram showing guide RNA, Cas9, DNA repair, promising applications, and important limitations.',
  },
  {
    id: 'silk-road-timeline',
    domain: 'history',
    icon: 'scroll',
    color: 'rose',
    label: 'Map the Silk Road',
    prompt:
      'Build a visual timeline and annotated map of the Silk Road, showing its major routes, goods, cultural exchanges, key turning points, and lasting influence.',
  },
  {
    id: 'web-request-journey',
    domain: 'technology',
    icon: 'globe',
    color: 'cyan',
    label: 'What happens after Enter?',
    prompt:
      'Trace what happens from entering a website URL to seeing a page: map DNS, TLS, servers, APIs, and browser rendering in a clear visual sequence with a short explanation of each step.',
  },
  {
    id: 'binary-search-walkthrough',
    domain: 'coding',
    icon: 'binary',
    color: 'blue',
    label: 'Visualize binary search',
    prompt:
      'Teach me binary search with an annotated step-by-step trace, a readable TypeScript implementation, its important edge cases, and an explanation of its O(log n) time complexity.',
  },
];

const CODE_QUERY_PATTERN =
  /\b(?:code|coding|programming|algorithm|algorithms|debug(?:ging)?|refactor|compile|compiler|typescript|javascript|python|rust|golang|java|kotlin|swift|ruby|php|sql|react|next\.js|node\.js|api|binary search|data structure|software development)\b/i;
const CODE_SNIPPET_PATTERN =
  /```|=>|\b(?:const|let|var)\s+[\w$]+\s*=|\bfunction\s+[\w$]+\s*\(|\bclass\s+[\w$]+\s*\{/i;
const RESEARCH_PATTERN =
  /\b(?:research|stud(?:y|ies)|evidence|paper|literature review|clinical trial|experiment|meta-analysis|systematic review|findings)\b/i;
const SPACE_PATTERN =
  /\b(?:space|planet|planets|moon|moons|star|stars|galaxy|galaxies|universe|cosmos|astronomy|astronomical|orbit|asteroid|comet|nebula|black hole|spacecraft|rocket)\b/i;
const SCIENCE_PATTERN =
  /\b(?:science|scientific|physics|chemistry|biology|biological|quantum|climate|gene|genetics|cell|cells|molecule|molecules|evolution|photosynthesis|crispr|ecosystem|neuron|energy)\b/i;
const HISTORY_PATTERN =
  /\b(?:history|historical|ancient|medieval|civilization|civilisations?|empire|dynasty|revolution|world war|silk road|renaissance|archaeology)\b/i;
const TECHNOLOGY_PATTERN =
  /\b(?:technology|technologies|artificial intelligence|machine learning|internet|computer|computing|robot|robotics|blockchain|encryption|semiconductor|chip|cybersecurity|cloud computing)\b/i;

const PLANET_PAIRS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bsaturn\b/i, 'Jupiter'],
  [/\bjupiter\b/i, 'Saturn'],
  [/\bmars\b/i, 'Earth'],
  [/\bearth\b/i, 'Mars'],
  [/\bvenus\b/i, 'Earth'],
  [/\bmercury\b/i, 'Mars'],
  [/\buranus\b/i, 'Neptune'],
  [/\bneptune\b/i, 'Uranus'],
  [/\bpluto\b/i, 'Eris'],
];

function cleanInlineText(value: string): string {
  return value
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTopic(userPrompt: string, assistantReply: string): string {
  let candidate = cleanInlineText(userPrompt);

  if (!candidate) {
    const heading = assistantReply.match(/^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/m);
    candidate = heading?.[1] ?? cleanInlineText(assistantReply).split(/[.!?]\s+/)[0] ?? '';
  }

  candidate = candidate
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
    .replace(/^(?:please\s+)?(?:can|could|would|will)\s+(?:you|we|i)\s+(?:please\s+)?/i, '')
    .replace(/^(?:what|who|when|where|why|how)\s+(?:(?:is|are|was|were|does|do|did|can|could|should|would)\s+)?/i, '')
    .replace(/^(?:i|we|you|they)\s+/i, '')
    .replace(/^(?:tell|teach)\s+me\s+(?:about|how\s+to|what)?\s*/i, '')
    .replace(
      /^(?:please\s+)?(?:explain|describe|define|summari[sz]e|outline|research|analy[sz]e|explore|compare|contrast|review|debug|fix|write|create|build|draw|show|give|provide|walk\s+me\s+through|implement|optimi[sz]e|use|design|refactor|calculate|identify|demonstrate)\s+(?:me\s+)?/i,
      '',
    )
    .replace(/^(?:about|on|for|to)\s+/i, '')
    .replace(
      /^(?:(?:the\s+)?(?:latest|recent|current)\s+)?(?:research|studies|evidence)\s+(?:(?:say|says|show|shows|suggest|suggests)\s+)?(?:about|on)\s+/i,
      '',
    )
    .replace(/^(?:the|a|an|this|that|my|our)\s+/i, '')
    .replace(/\b(?:work|works|function|functions|happen|happens|occur|occurs)\s*[?!.]*$/i, '')
    .replace(/[?!.]+$/g, '')
    .replace(/^[\s"'“”‘’]+|[\s"'“”‘’]+$/g, '')
    .trim();

  if (!candidate) return 'this topic';
  const words = candidate.split(/\s+/);
  return words.length > 14 ? `${words.slice(0, 14).join(' ')}…` : candidate;
}

function makeSuggestion(
  category: FollowUpCategory,
  prompt: string,
): FollowUpSuggestion {
  return {
    category,
    prompt,
    icon: FOLLOW_UP_CATEGORY_ICONS[category],
    color: FOLLOW_UP_CATEGORY_COLORS[category],
  };
}

/**
 * Deterministically turns the current exchange into four useful next questions.
 * Both sides of the exchange contribute signals (for example, a research-heavy
 * answer or a code sample), while the user's wording supplies the topic label.
 */
export function generateSmartFollowUps(
  userPrompt: string,
  assistantReply: string,
): FollowUpSuggestion[] {
  const question = cleanInlineText(userPrompt);
  const answer = cleanInlineText(assistantReply);
  const context = `${question}\n${answer}`;
  const topic = extractTopic(userPrompt, assistantReply);

  if (/\bjupiter\b/i.test(context)) {
    return [
      makeSuggestion(
        'visual',
        "Show photos of Jupiter's Great Red Spot & major moons (Europa, Io)",
      ),
      makeSuggestion('compare', 'Compare Jupiter vs. Saturn in a detailed table'),
      makeSuggestion('deep-dive', 'Which spacecraft missions have explored Jupiter?'),
      makeSuggestion(
        'practical',
        "What would a future mission need to survive Jupiter's intense radiation?",
      ),
    ];
  }

  const hasUserCode = CODE_SNIPPET_PATTERN.test(userPrompt);
  const isCoding = CODE_QUERY_PATTERN.test(question) || hasUserCode;
  const isResearch = RESEARCH_PATTERN.test(question) || RESEARCH_PATTERN.test(answer);
  const isSpace = SPACE_PATTERN.test(context);
  const isHistory = HISTORY_PATTERN.test(context);
  const isScience = SCIENCE_PATTERN.test(context);
  const isTechnology = TECHNOLOGY_PATTERN.test(context);
  const language = getProgrammingLanguage(context);

  if (isCoding) {
    const codeExampleInAnswer = CODE_SNIPPET_PATTERN.test(assistantReply);
    const practicalPrompt = hasUserCode
      ? 'Review the supplied code for bugs, edge cases, and performance, then suggest a tested refactor.'
      : codeExampleInAnswer
        ? 'Turn the code example from the answer into a tested, production-ready version with clear comments.'
        : `Show a small, runnable${language ? ` ${language}` : ''} example for ${topic}, with tests and a short explanation.`;

    return [
      makeSuggestion(
        'visual',
        `Draw a step-by-step diagram of how ${topic} works, including its key inputs and branches.`,
      ),
      makeSuggestion(
        'compare',
        `Compare the main approaches to ${topic} by readability, runtime, and maintainability.`,
      ),
      makeSuggestion(
        'deep-dive',
        `Explain the tricky edge cases, complexity, and failure modes for ${topic}.`,
      ),
      makeSuggestion('practical', practicalPrompt),
    ];
  }

  if (isResearch) {
    return [
      makeSuggestion(
        'visual',
        `Build a visual map of the major findings on ${topic} and show how the ideas connect.`,
      ),
      makeSuggestion(
        'compare',
        `Compare the strongest studies on ${topic} by method, results, and limitations.`,
      ),
      makeSuggestion(
        'deep-dive',
        `Summarize landmark studies, the quality of evidence, and open questions about ${topic}.`,
      ),
      makeSuggestion(
        'practical',
        `What practical conclusions can we draw from the evidence on ${topic}, and what remains uncertain?`,
      ),
    ];
  }

  if (isHistory) {
    return [
      makeSuggestion(
        'visual',
        `Build a visual timeline and annotated map of ${topic}, highlighting its turning points.`,
      ),
      makeSuggestion(
        'compare',
        `Compare the key people, societies, or strategies connected to ${topic}.`,
      ),
      makeSuggestion(
        'deep-dive',
        `Explore the causes, turning points, and long-term consequences of ${topic}.`,
      ),
      makeSuggestion(
        'practical',
        `What lessons can we draw from ${topic}, and where do modern comparisons break down?`,
      ),
    ];
  }

  if (isSpace) {
    const planetPair = PLANET_PAIRS.find(([pattern]) => pattern.test(context))?.[1];
    return [
      makeSuggestion(
        'visual',
        `Show a labeled visual guide to ${topic}, highlighting its key features and place in the cosmos.`,
      ),
      makeSuggestion(
        'compare',
        planetPair
          ? `Compare ${topic} with ${planetPair} by size, composition, and exploration history.`
          : `Compare ${topic} with a closely related cosmic object by size, composition, and behavior.`,
      ),
      makeSuggestion(
        'deep-dive',
        `Which missions and major discoveries have changed what we know about ${topic}?`,
      ),
      makeSuggestion(
        'practical',
        `How could scientists observe or explore ${topic}, and what tools would they need?`,
      ),
    ];
  }

  if (isScience) {
    return [
      makeSuggestion(
        'visual',
        `Draw a labeled diagram showing the key mechanisms behind ${topic}.`,
      ),
      makeSuggestion(
        'compare',
        `Compare the leading explanations or models for ${topic}, including where they agree and differ.`,
      ),
      makeSuggestion(
        'deep-dive',
        `What is the strongest evidence for ${topic}, and which scientific questions remain open?`,
      ),
      makeSuggestion(
        'practical',
        `Show one real-world application of ${topic} and explain how it works step by step.`,
      ),
    ];
  }

  if (isTechnology) {
    return [
      makeSuggestion(
        'visual',
        `Diagram how ${topic} works, from its inputs through to the final result.`,
      ),
      makeSuggestion(
        'compare',
        `Compare the leading tools or architectures for ${topic}, with clear trade-offs.`,
      ),
      makeSuggestion(
        'deep-dive',
        `Explain the key engineering decisions, risks, and open challenges behind ${topic}.`,
      ),
      makeSuggestion(
        'practical',
        `Give me a hands-on project that demonstrates ${topic}, with a clear step-by-step plan.`,
      ),
    ];
  }

  return [
    makeSuggestion(
      'visual',
      `Show a visual guide to ${topic}, highlighting its key parts and how they fit together.`,
    ),
    makeSuggestion(
      'compare',
      `Compare ${topic} with a closely related alternative in a concise table.`,
    ),
    makeSuggestion(
      'deep-dive',
      `Explore the key mechanisms, history, and lesser-known details behind ${topic}.`,
    ),
    makeSuggestion(
      'practical',
      `Give me a step-by-step way to apply what I learned about ${topic}.`,
    ),
  ];
}

function getProgrammingLanguage(text: string): string | null {
  const languages: ReadonlyArray<readonly [string, RegExp]> = [
    ['TypeScript', /\btypescript\b/i],
    ['JavaScript', /\bjavascript\b/i],
    ['Python', /\bpython\b/i],
    ['Rust', /\brust\b/i],
    ['Go', /\b(?:golang|go)\b/i],
    ['Java', /\bjava\b/i],
    ['C#', /\bc#\b/i],
    ['C++', /\bc\+\+\b/i],
    ['SQL', /\bsql\b/i],
    ['Ruby', /\bruby\b/i],
    ['Swift', /\bswift\b/i],
    ['Kotlin', /\bkotlin\b/i],
  ];

  return languages.find(([, pattern]) => pattern.test(text))?.[0] ?? null;
}

export interface StreamFrameBatcher {
  /** Add a streamed text chunk; repeated calls are grouped into 16ms frames. */
  (chunk: string): void;
  push(chunk: string): void;
  /** Flush the pending batch now, for example when the stream completes. */
  flush(): void;
  /** Discard pending chunks and cancel the scheduled frame. */
  cancel(): void;
}

const STREAM_FRAME_INTERVAL_MS = 16;

/**
 * Coalesces rapid SSE token chunks into one callback per 16ms (about 60 FPS).
 * The callback receives the text accumulated since the previous frame; call
 * `flush()` when a stream ends to deliver any final partial batch immediately.
 */
export function createStreamFrameBatcher(
  onFlush: (accumulated: string) => void,
): StreamFrameBatcher {
  let pendingChunks: string[] = [];
  let scheduledFrame: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    if (scheduledFrame !== null) {
      clearTimeout(scheduledFrame);
      scheduledFrame = null;
    }
    if (pendingChunks.length === 0) return;

    const accumulated = pendingChunks.join('');
    pendingChunks = [];
    onFlush(accumulated);
  };

  const push = (chunk: string) => {
    if (chunk.length === 0) return;
    pendingChunks.push(chunk);
    if (scheduledFrame === null) {
      scheduledFrame = setTimeout(flush, STREAM_FRAME_INTERVAL_MS);
    }
  };

  const batcher = ((chunk: string) => push(chunk)) as StreamFrameBatcher;
  batcher.push = push;
  batcher.flush = flush;
  batcher.cancel = () => {
    if (scheduledFrame !== null) {
      clearTimeout(scheduledFrame);
      scheduledFrame = null;
    }
    pendingChunks = [];
  };

  return batcher;
}
