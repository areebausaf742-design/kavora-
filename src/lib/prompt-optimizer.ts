/**
 * Kavora prompt optimizer and quality grader.
 * Pure utilities for scoring, rewriting, and templating prompts.
 */

export type PromptDimensionId = "clarity" | "context" | "constraints" | "format";

export interface DimensionScore {
  id: PromptDimensionId;
  label: string;
  score: number;
  suggestions: string[];
}

export interface PromptQualityReport {
  overallScore: number;
  dimensions: DimensionScore[];
  suggestions: string[];
  wordCount: number;
  characterCount: number;
  variableCount: number;
  grade: string;
}

export const PROMPT_STORAGE_KEY = "kavora.prompt.draft";
export const PROMPT_WORKBENCH_STORAGE_KEY = PROMPT_STORAGE_KEY;

const VARIABLE_PATTERN = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;

function clampScore(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function extractVariables(prompt: string): string[] {
  if (typeof prompt !== "string" || !prompt) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  VARIABLE_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VARIABLE_PATTERN.exec(prompt)) !== null) {
    const name = match[1];
    if (name && !seen.has(name)) {
      seen.add(name);
      result.push(name);
    }
  }
  return result;
}

export function interpolatePrompt(
  template: string,
  values: Record<string, string>,
): string {
  if (typeof template !== "string" || !template) return "";
  if (!values || typeof values !== "object") return template;
  return template.replace(VARIABLE_PATTERN, (placeholder, name: string) => {
    const value = values[name];
    if (typeof value === "string" && value.trim().length > 0) return value;
    return placeholder;
  });
}

export function getGradeLabel(score: number): string {
  const safe = clampScore(score);
  if (safe >= 85) return "Excellent";
  if (safe >= 70) return "Strong";
  if (safe >= 50) return "Developing";
  if (safe >= 30) return "Weak";
  return "Needs work";
}

function inferRole(lower: string): string {
  if (
    lower.includes("debug") ||
    lower.includes("bug") ||
    lower.includes("refactor") ||
    lower.includes("typescript") ||
    lower.includes("javascript") ||
    lower.includes("python") ||
    lower.includes("function") ||
    lower.includes("api") ||
    lower.includes("database") ||
    lower.includes("code")
  ) {
    return "senior software engineer";
  }
  if (
    lower.includes("review") ||
    lower.includes("audit") ||
    lower.includes("security")
  ) {
    return "principal code reviewer";
  }
  if (
    lower.includes("architecture") ||
    lower.includes("system design") ||
    lower.includes("roadmap") ||
    lower.includes("product") ||
    lower.includes("feature")
  ) {
    return "product architect";
  }
  if (
    lower.includes("research") ||
    lower.includes("market") ||
    lower.includes("competitor") ||
    lower.includes("study")
  ) {
    return "research analyst";
  }
  if (
    lower.includes("write") ||
    lower.includes("essay") ||
    lower.includes("blog") ||
    lower.includes("marketing")
  ) {
    return "content strategist";
  }
  return "expert assistant";
}

export function analyzePrompt(prompt: string): PromptQualityReport {
  const text = typeof prompt === "string" ? prompt : "";
  const trimmed = text.trim();
  const characterCount = trimmed.length;
  const wordCount = trimmed
    ? trimmed.split(/\s+/).filter(Boolean).length
    : 0;
  const variables = extractVariables(text);
  const variableCount = variables.length;

  if (!trimmed) {
    const emptyDimensions: DimensionScore[] = [
      {
        id: "clarity",
        label: "Clarity",
        score: 0,
        suggestions: [
          "Start with a clear action verb such as write, explain, or analyze.",
          "State the exact outcome you want in one sentence.",
        ],
      },
      {
        id: "context",
        label: "Context Depth",
        score: 0,
        suggestions: [
          "Add background, audience, and goal so the model has full context.",
          "Include concrete details, data, or examples that ground the request.",
        ],
      },
      {
        id: "constraints",
        label: "Constraints",
        score: 0,
        suggestions: [
          "Add explicit constraints with must, never, and only to bound the answer.",
          "Specify limits such as word count, tone, or deadline.",
        ],
      },
      {
        id: "format",
        label: "Output Format",
        score: 0,
        suggestions: [
          "Define the output format with headings, lists, or a table.",
          "Use a structured schema with Role, Objective, Constraints, and Output Schema.",
        ],
      },
    ];
    return {
      overallScore: 0,
      dimensions: emptyDimensions,
      suggestions: emptyDimensions.flatMap((d) => d.suggestions),
      wordCount: 0,
      characterCount: 0,
      variableCount: 0,
      grade: getGradeLabel(0),
    };
  }

  const lower = trimmed.toLowerCase();

  let clarity = 0;
  if (characterCount >= 400) clarity += 30;
  else if (characterCount >= 200) clarity += 25;
  else if (characterCount >= 100) clarity += 20;
  else if (characterCount >= 50) clarity += 12;
  else if (characterCount >= 20) clarity += 6;
  else clarity += 2;

  const actionVerbs = [
    "write",
    "create",
    "build",
    "explain",
    "summarize",
    "analyze",
    "design",
    "review",
    "refactor",
    "debug",
    "generate",
    "translate",
    "compare",
    "list",
    "describe",
    "implement",
    "fix",
    "optimize",
    "plan",
    "draft",
    "evaluate",
    "research",
    "code",
  ];
  if (actionVerbs.some((verb) => lower.includes(verb))) clarity += 20;
  if (/\d/.test(trimmed)) clarity += 15;
  if (lower.includes("example") || lower.includes("for example")) clarity += 10;
  if (trimmed.includes("?") || trimmed.includes(":")) clarity += 5;
  if (
    lower.includes("something") ||
    lower.includes("stuff") ||
    lower.includes("whatever")
  ) {
    clarity -= 10;
  }
  clarity = clampScore(clarity);

  let context = 0;
  if (wordCount >= 150) context += 30;
  else if (wordCount >= 100) context += 25;
  else if (wordCount >= 60) context += 20;
  else if (wordCount >= 30) context += 12;
  else if (wordCount >= 10) context += 5;

  const contextKeywords = [
    "context",
    "background",
    "audience",
    "because",
    "given",
    "goal",
    "purpose",
    "scenario",
    "currently",
    "previously",
    "user",
    "customer",
    "team",
    "project",
    "when",
    "for",
  ];
  const foundContext = contextKeywords.filter((k) => lower.includes(k)).length;
  context += Math.min(30, foundContext * 5);
  if (variableCount > 0) context += 15;
  const sentenceCount = trimmed
    .split(/[.!?]+/)
    .filter((s) => s.trim().length > 0).length;
  if (sentenceCount >= 3) context += 15;
  else if (sentenceCount >= 2) context += 8;
  context = clampScore(context);

  let constraints = 0;
  const constraintKeywords = [
    "must",
    "never",
    "always",
    "only",
    "limit",
    "within",
    "at most",
    "at least",
    "without",
    "avoid",
    "ensure",
    "required",
    "do not",
    "maximum",
    "minimum",
    "budget",
    "deadline",
    "tone",
    "style",
    "concise",
    "brief",
    "detailed",
    "constraints",
    "rules",
  ];
  const foundConstraints = constraintKeywords.filter((k) =>
    lower.includes(k),
  ).length;
  constraints += Math.min(40, foundConstraints * 5);
  if (/\d/.test(trimmed)) constraints += 20;
  if (
    lower.includes("never") ||
    lower.includes("avoid") ||
    lower.includes("without") ||
    lower.includes("do not")
  ) {
    constraints += 15;
  }
  if (lower.includes("tone") || lower.includes("style")) constraints += 10;
  if (lower.includes("constraints") || lower.includes("rules")) {
    constraints += 15;
  }
  constraints = clampScore(constraints);

  let format = 0;
  const formatKeywords = [
    "format",
    "table",
    "list",
    "bullet",
    "json",
    "markdown",
    "code block",
    "headings",
    "sections",
    "schema",
    "example output",
    "step-by-step",
    "steps",
    "paragraph",
    "summary",
    "outline",
    "columns",
    "rows",
    "output schema",
    "output format",
  ];
  const foundFormat = formatKeywords.filter((k) => lower.includes(k)).length;
  format += Math.min(40, foundFormat * 5);
  const hasRole = lower.includes("role:");
  const hasObjective = lower.includes("objective:");
  const hasOutput =
    lower.includes("output schema:") ||
    lower.includes("output format:") ||
    lower.includes("output:");
  if (hasRole && hasObjective && hasOutput) format += 30;
  else if (hasRole || hasObjective || hasOutput) format += 15;
  if (lower.includes("example output") || lower.includes("example:")) {
    format += 15;
  }
  const newlineCount = (trimmed.match(/\n/g) || []).length;
  if (newlineCount >= 3) format += 15;
  else if (newlineCount >= 1) format += 8;
  format = clampScore(format);

  const claritySuggestions =
    clarity < 80
      ? [
          "Start with a clear action verb such as write, explain, or analyze.",
          "Add specific numbers, examples, or named entities to remove ambiguity.",
          "State the exact outcome you want in one sentence.",
        ]
      : [];
  const contextSuggestions =
    context < 80
      ? [
          "Add background, audience, and goal so the model has full context.",
          "Include concrete details, data, or examples that ground the request.",
          "Use template variables for reusable details that change often.",
        ]
      : [];
  const constraintSuggestions =
    constraints < 80
      ? [
          "Add explicit constraints with must, never, and only to bound the answer.",
          "Specify limits such as word count, tone, or deadline.",
          "Name what to avoid so the output stays focused.",
        ]
      : [];
  const formatSuggestions =
    format < 80
      ? [
          "Define the output format with headings, lists, or a table.",
          "Provide an example of the desired output shape.",
          "Use a structured schema with Role, Objective, Constraints, and Output Schema.",
        ]
      : [];

  const dimensions: DimensionScore[] = [
    { id: "clarity", label: "Clarity", score: clarity, suggestions: claritySuggestions },
    {
      id: "context",
      label: "Context Depth",
      score: context,
      suggestions: contextSuggestions,
    },
    {
      id: "constraints",
      label: "Constraints",
      score: constraints,
      suggestions: constraintSuggestions,
    },
    {
      id: "format",
      label: "Output Format",
      score: format,
      suggestions: formatSuggestions,
    },
  ];

  const overallScore = clampScore(
    (clarity + context + constraints + format) / 4,
  );

  return {
    overallScore,
    dimensions,
    suggestions: dimensions.flatMap((d) => d.suggestions),
    wordCount,
    characterCount,
    variableCount,
    grade: getGradeLabel(overallScore),
  };
}

export function optimizePrompt(prompt: string): string {
  const trimmed = typeof prompt === "string" ? prompt.trim() : "";
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  const alreadyStructured =
    lower.includes("role:") &&
    lower.includes("objective:") &&
    (lower.includes("output schema:") || lower.includes("output format:"));
  if (alreadyStructured) return trimmed;
  const role = inferRole(lower);
  const lines = [
    `Role: You are a ${role}.`,
    "",
    `Objective: ${trimmed}`,
    "",
    "Context: Apply the request for the intended audience and goal. Use the provided background and any variable values exactly as given. Prefer concrete details over assumptions.",
    "",
    "Constraints:",
    "- You must stay within the scope described in the Objective.",
    "- Never add unsupported claims or filler.",
    "- Avoid repetition and vague language.",
    "- Only use information provided in the prompt and context.",
    "- Keep the response concise, accurate, and actionable.",
    "",
    "Output Schema:",
    "- Return a structured response using clear headings.",
    "- Use a numbered list for steps and a table when comparing options.",
    "- End with a short summary and next actions.",
    "- Format code blocks with the correct language when relevant.",
  ];
  return lines.join("\n");
}
