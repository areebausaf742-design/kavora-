import { instantKind } from '@/lib/ai/speed-router';
import type { ChatMessage, ChatStreamEvent } from '@/lib/ai/types';
import type { ValidatedChatRequest } from '@/lib/ai/validation';
import {
  evaluateMathExpression, queryKnowledgeIndex,
  type AnalyzeCodeStructureInput, type AnalyzeCodeStructureOutput,
  type CalculateAndVerifyInput, type CalculateAndVerifyOutput,
  type QueryKnowledgeIndexOutput, type ServerToolName, type SupportedCodeLanguage,
} from '@/server/tools/tool-registry';
import type { LiveIntelligenceResult } from '@/server/tools/live-intelligence';

export interface PlannedToolCall {
  tool: ServerToolName;
  input: Record<string, unknown>;
  rationale: string;
}

export const MARKDOWN_FENCE = '`'.repeat(3);
function splitIntoChunks(text: string, chunkSize = 140): string[] {
  const characters = Array.from(text);
  const chunks: string[] = [];
  for (let index = 0; index < characters.length; index += chunkSize) {
    chunks.push(characters.slice(index, index + chunkSize).join(''));
  }
  return chunks;
}

async export function emitText(
  text: string,
  signal: AbortSignal,
  emit: (event: ChatStreamEvent) => void,
): Promise<void> {
  for (const content of splitIntoChunks(text)) {
    if (signal.aborted) return;
    emit({ type: 'delta', content });
    // Yield between chunks so consumers can observe progressive local responses too.
    await Promise.resolve();
  }
}

export function compactPrompt(value: string, maxLength = 220): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

export function getLatestUserPrompt(messages: ChatMessage[]): string {
  let latestUser: ChatMessage | undefined;
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role === 'user') {
      latestUser = message;
      break;
    }
  }
  return latestUser?.content ?? messages.at(-1)?.content ?? 'Help me solve a problem.';
}

export function isFollowUp(prompt: string): boolean {
  return (
    prompt.length < 100 &&
    /^(?:(?:and|also|but)\s+)?(?:it|that|this|those|these|them|continue|go on|do that|why|how|more|expand|shorter|same|yes|no)\b/i.test(
      prompt.trim(),
    )
  );
}

export function codeLanguage(prompt: string): 'typescript' | 'javascript' | 'python' {
  if (/\bpython\b|\bpy\b/i.test(prompt)) return 'python';
  if (/\bjavascript\b|\bnode(?:\.js)?\b|\bjs\b/i.test(prompt)) return 'javascript';
  return 'typescript';
}

export function codeForPrompt(
  prompt: string,
  language: 'typescript' | 'javascript' | 'python',
): string | undefined {
  const lowerPrompt = prompt.toLowerCase();

  if (/\bbinary\s+search\b/.test(lowerPrompt)) {
    const descending = /\b(ascending|descending)\b/.exec(lowerPrompt)?.[1] === 'descending';
    const last = /\b(first|last) (?:match|occurrence|index)\b/.exec(lowerPrompt)?.[1] === 'last';
    const operator = descending ? '>' : '<';
    const equality = last ? ' || value === target' : '';
    if (language === 'python') {
      return [
        'def binary_search(values: list[int], target: int) -> int:',
        '    lo, hi = 0, len(values)',
        '    while lo < hi:',
        '        mid = lo + (hi - lo) // 2',
        '        value = values[mid]',
        `        if value ${operator} target${last ? ' or value == target' : ''}:`,
        '            lo = mid + 1',
        '        else:',
        '            hi = mid',
        ...(last ? ['    lo -= 1'] : []),
        '    return lo if 0 <= lo < len(values) and values[lo] == target else -1',
      ].join('\n');
    }
    const args =
      language === 'typescript' ? 'values: readonly number[], target: number' : 'values, target';
    return [
      `export function binarySearch(${args})${language === 'typescript' ? ': number' : ''} {`,
      '  let lo = 0;',
      '  let hi = values.length;',
      '  while (lo < hi) {',
      '    const mid = lo + Math.floor((hi - lo) / 2);',
      '    const value = values[mid];',
      `    if (value ${operator} target${equality}) lo = mid + 1;`,
      '    else hi = mid;',
      '  }',
      ...(last ? ['  lo -= 1;'] : []),
      '  return lo >= 0 && lo < values.length && values[lo] === target ? lo : -1;',
      '}',
    ].join('\n');
  }

  if (/\bfibonacci\b|\bfib\b/.test(lowerPrompt)) {
    if (language === 'python') {
      return `def fibonacci(index: int) -> int:\n    if not isinstance(index, int) or index < 0:\n        raise ValueError("index must be a non-negative integer")\n\n    previous, current = 0, 1\n    for _ in range(index):\n        previous, current = current, previous + current\n    return previous`;
    }
    if (language === 'javascript') {
      return `export function fibonacci(index) {\n  if (!Number.isInteger(index) || index < 0) {\n    throw new RangeError('index must be a non-negative integer');\n  }\n\n  let previous = 0;\n  let current = 1;\n  for (let step = 0; step < index; step += 1) {\n    [previous, current] = [current, previous + current];\n  }\n  return previous;\n}`;
    }
    return `export function fibonacci(index: number): number {\n  if (!Number.isSafeInteger(index) || index < 0) {\n    throw new RangeError('index must be a non-negative safe integer');\n  }\n\n  let previous = 0;\n  let current = 1;\n  for (let step = 0; step < index; step += 1) {\n    [previous, current] = [current, previous + current];\n  }\n  return previous;\n}`;
  }

  if (/\b(?:deduplicat\w*|remove duplicates)\b/.test(lowerPrompt)) {
    if (language === 'python')
      return 'def deduplicate(values):\n    return list(dict.fromkeys(values))';
    if (language === 'javascript')
      return 'export const deduplicate = (values) => [...new Set(values)];';
    return 'export const deduplicate = <T>(values: readonly T[]): T[] => [...new Set(values)];';
  }
}

export function knownExplanation(prompt: string): string | undefined {
  const lowerPrompt = prompt.toLowerCase();
  const inlineCode = '`';

  if (
    /\bsliding[- ]window\b/.test(lowerPrompt) &&
    /\brate[- ]limit|limiter|requests?\b/.test(lowerPrompt)
  ) {
    return `A sliding-window rate limiter records the time of each request for a client. For a new request, it discards timestamps older than the configured window, then accepts the request only if the remaining count is below the limit.\n\nUnlike a fixed-window counter, the window moves with time, which avoids a burst of nearly twice the limit across a clock boundary. The trade-off is that exact timestamp storage uses more memory; production systems often use a bounded queue, a sorted set, or an approximate sliding-window counter.`;
  }

  if (/\bserver[- ]sent events\b|\bsse\b/.test(lowerPrompt)) {
    return `Server-Sent Events (SSE) is a one-way streaming format over an HTTP response. The server keeps the response open and sends UTF-8 frames such as ${MARKDOWN_FENCE}data: {"type":"delta"}\n\n${MARKDOWN_FENCE}; the blank line ends each event.\n\nIt fits token-by-token assistant output because it works with standard HTTP and supports reconnect semantics. The client reads the stream incrementally; the server should disable buffering and close or cancel upstream work when the client disconnects.`;
  }

  if (/\bbinary\s+search\b/.test(lowerPrompt)) {
    return `Binary search locates a value in a sorted collection by repeatedly checking the middle element. Each comparison discards half of the remaining range, so the time complexity is O(log n), with O(1) extra space for the iterative form.\n\nThe key precondition is that the input is sorted using the same ordering as the comparison. If duplicate values are present, a basic implementation returns a matching index, not necessarily the first one.`;
  }

  if (/\basync(?:hronous)?\b|\bpromise\b|\bawait\b/.test(lowerPrompt)) {
    return `A promise represents the eventual result of an asynchronous operation. In JavaScript, ${inlineCode}await${inlineCode} pauses the current async function until the promise settles, then returns its value or throws its rejection.\n\nUse ${inlineCode}try/catch${inlineCode} around awaited operations when you can recover or add context. For independent tasks, ${inlineCode}Promise.all${inlineCode} runs them concurrently; use sequential ${inlineCode}await${inlineCode} only when later work depends on earlier results.`;
  }

  return undefined;
}

// ============================================================================
// Server-Side ReAct Planner & Tool Observation Synthesizer
// ============================================================================

function trimUnbalancedClosingParens(expr: string): string {
  let candidate = expr
    .trim()
    .replace(/[.,;:?!]+$/, '')
    .trim();
  while (candidate.endsWith(')')) {
    let balance = 0;
    for (const ch of candidate) {
      if (ch === '(') balance += 1;
      else if (ch === ')') balance -= 1;
    }
    if (balance < 0) {
      candidate = candidate.slice(0, -1).trim();
    } else {
      break;
    }
  }
  return candidate;
}

function extractMathExpressionFromPrompt(prompt: string): string | undefined {
  // Remove fenced code blocks and URLs before scanning for mathematical expressions.
  const withoutCode = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ');

  const candidates: string[] = [];

  // 1. Backtick-enclosed expressions such as `(128 * 45) + sqrt(144)`
  for (const match of withoutCode.matchAll(/`([^`\n]{3,240})`/g)) {
    if (match[1]) candidates.push(match[1]);
  }

  // 2. Expressions starting with a math function or containing binary operators across numbers/parens
  const exprPattern =
    /(?:(?:sqrt|abs|round|floor|ceil|ln|log2|log10|log|exp|pow|min|max|sum|avg|mean)\s*\([^;\n]{1,180}\)|[\d_().]+\s*(?:\*\*|[+\-*/%^])\s*(?:(?:sqrt|abs|round|floor|ceil|ln|log2|log10|log|exp|pow|min|max|sum|avg|mean)\s*\([^;\n]{1,120}\)|[\d_.,+\-*/%^()\s]{1,180}))/gi;

  for (const match of withoutCode.matchAll(exprPattern)) {
    if (match[0]) candidates.push(match[0]);
  }

  for (const raw of candidates) {
    const cleaned = trimUnbalancedClosingParens(raw);
    if (cleaned.length < 3) continue;
    // Must contain at least one arithmetic operator or supported math function call.
    const hasOperatorOrFn =
      /(?:\*\*|[+\-*/%^])/.test(cleaned) ||
      /\b(?:sqrt|abs|round|floor|ceil|ln|log2|log10|log|exp|pow|min|max|sum|avg|mean)\s*\(/i.test(
        cleaned,
      );
    if (!hasOperatorOrFn) continue;
    // Avoid bare hyphenated ranges like "10-15" unless explicit compute intent is present.
    if (
      /^\d+\s*-\s*\d+$/.test(cleaned) &&
      !/\b(?:calculate|compute|evaluate|solve|what\s+is|minus|subtract)\b/i.test(withoutCode)
    ) {
      continue;
    }

    try {
      evaluateMathExpression(cleaned);
      return cleaned;
    } catch {
      // Try next candidate
    }
  }

  return undefined;
}

function extractCalculateInput(prompt: string): CalculateAndVerifyInput | undefined {
  const expression = extractMathExpressionFromPrompt(prompt);
  let values: number[] | undefined;
  let latencyProfile: CalculateAndVerifyInput['latencyProfile'];
  let tokenBudget: CalculateAndVerifyInput['tokenBudget'];

  // Extract numeric bracketed array `[10, 20, 30, ...]` when statistical/latency analysis is requested.
  const arrayMatch = /\[(\s*-?\d+(?:\.\d+)?(?:\s*,\s*-?\d+(?:\.\d+)?){2,}\s*)\]/.exec(prompt);
  if (arrayMatch?.[1]) {
    const parsed = arrayMatch[1]
      .split(',')
      .map((item) => Number(item.trim()))
      .filter((n) => Number.isFinite(n));
    if (parsed.length >= 3) {
      if (/\b(?:latenc\w*|slo|p95|p99|rps|ms)\b/i.test(prompt) && parsed.every((n) => n >= 0)) {
        const rpsMatch = /(\d+(?:\.\d+)?)\s*(?:rps|req(?:uests)?\s*\/\s*s(?:ec)?)\b/i.exec(prompt);
        const sloMatch = /\bslo(?:\s+of|\s*[:=])?\s*(\d+(?:\.\d+)?)\s*ms\b/i.exec(prompt);
        latencyProfile = {
          samplesMs: parsed,
          ...(rpsMatch ? { rps: Number(rpsMatch[1]) } : {}),
          ...(sloMatch ? { targetSloMs: Number(sloMatch[1]) } : {}),
        };
      } else {
        values = parsed;
      }
    }
  }

  // Extract standalone RPS + latency/SLO profile even without a sample array.
  if (!latencyProfile && /\b(?:rps|requests?\s*\/\s*s(?:ec)?)\b/i.test(prompt)) {
    const rpsMatch = /(\d+(?:\.\d+)?)\s*(?:rps|req(?:uests)?\s*\/\s*s(?:ec)?)\b/i.exec(prompt);
    const latMatch = /(\d+(?:\.\d+)?)\s*ms\b/i.exec(prompt);
    const sloMatch = /\bslo(?:\s+of|\s*[:=])?\s*(\d+(?:\.\d+)?)\s*ms\b/i.exec(prompt);
    if (rpsMatch && latMatch) {
      latencyProfile = {
        rps: Number(rpsMatch[1]),
        baseLatencyMs: Number(latMatch[1]),
        ...(sloMatch ? { targetSloMs: Number(sloMatch[1]) } : {}),
      };
    }
  }

  // Extract token cost budget when prompt/completion tokens or daily token spend are mentioned.
  if (
    /\btokens?\b/i.test(prompt) &&
    /\b(?:cost|budget|price|spend|monthly|daily|usd|\$)\b/i.test(prompt)
  ) {
    const promptTokMatch = /(\d[\d_,]*)\s*(?:prompt|input)\s*tokens?/i.exec(prompt);
    const compTokMatch = /(\d[\d_,]*)\s*(?:completion|output)\s*tokens?/i.exec(prompt);
    const rpdMatch = /(\d[\d_,]*)\s*(?:requests?|calls?|queries)\s*(?:\/|\s+per\s+)\s*day/i.exec(
      prompt,
    );
    const genericTokMatch = /(\d[\d_,]*)\s*tokens?/i.exec(prompt);

    const parseCount = (raw: string | undefined): number | undefined => {
      if (!raw) return undefined;
      const num = Number(raw.replaceAll(',', '').replaceAll('_', ''));
      return Number.isFinite(num) && num >= 0 ? num : undefined;
    };

    const pTokens = parseCount(promptTokMatch?.[1]) ?? parseCount(genericTokMatch?.[1]);
    const cTokens = parseCount(compTokMatch?.[1]) ?? (promptTokMatch ? 0 : undefined);

    if (pTokens !== undefined && cTokens !== undefined) {
      tokenBudget = {
        promptTokens: pTokens,
        completionTokens: cTokens,
        ...(parseCount(rpdMatch?.[1]) !== undefined
          ? { requestsPerDay: parseCount(rpdMatch?.[1]) }
          : {}),
      };
    }
  }

  if (!expression && !values && !latencyProfile && !tokenBudget) {
    return undefined;
  }

  return {
    ...(expression ? { expression } : {}),
    ...(values ? { values } : {}),
    ...(latencyProfile ? { latencyProfile } : {}),
    ...(tokenBudget ? { tokenBudget } : {}),
  };
}

function normalizeFenceLanguage(hint: string | undefined): SupportedCodeLanguage | undefined {
  if (!hint) return undefined;
  const lower = hint.toLowerCase().trim();
  if (lower === 'ts' || lower === 'tsx' || lower === 'typescript') return 'typescript';
  if (lower === 'js' || lower === 'jsx' || lower === 'javascript') return 'javascript';
  if (lower === 'py' || lower === 'python') return 'python';
  if (lower === 'sql' || lower === 'postgres' || lower === 'postgresql') return 'sql';
  return undefined;
}

function extractAnalyzeCodeInput(prompt: string): AnalyzeCodeStructureInput | undefined {
  if (/^\s*(?:please\s+)?(?:summarize|summarise|recap)\b/i.test(prompt)) {
    return undefined;
  }

  const fenceMatch = /```([\w+#.-]*)[^\S\r\n]*\r?\n([\s\S]*?)```/.exec(prompt);
  if (fenceMatch?.[2]?.trim()) {
    const lang = normalizeFenceLanguage(fenceMatch[1]);
    return {
      code: fenceMatch[2].trim(),
      ...(lang ? { language: lang } : {}),
      goal: compactPrompt(
        prompt.replace(/```[\s\S]*?```/g, '').trim() || 'Architecture & security review',
        200,
      ),
    };
  }

  const hasAnalysisIntent =
    /\b(?:analyze|analyse|audit|refactor|complexity|cyclomatic|security|vulnerab\w*|sql\s+injection|code\s+structure|review\s+this\s+(?:code|query|function))\b/i.test(
      prompt,
    );
  if (!hasAnalysisIntent) return undefined;

  // Check for inline SQL statement or inline code block following a colon/newline.
  const sqlSnippet =
    /\b((?:SELECT|INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM|CREATE\s+TABLE)[\s\S]{10,4000})/i.exec(
      prompt,
    )?.[1];
  if (sqlSnippet) {
    return {
      code: sqlSnippet.trim(),
      language: 'sql',
      goal: 'SQL security & query structure review',
    };
  }

  const codeAfterColon =
    /:\s*\n?((?:export\s+|async\s+|function\s+|def\s+|class\s+|const\s+)[\s\S]{12,4000})/.exec(
      prompt,
    )?.[1];
  if (codeAfterColon) {
    return {
      code: codeAfterColon.trim(),
      goal: 'Static complexity, security & refactoring analysis',
    };
  }

  return undefined;
}

export const GREETING_PATTERN =
  /^(hi+|hello+|hey+|yo+|sup|good\s+(morning|afternoon|evening)|thanks|thank\s+you|how\s+are\s+you|what\s+can\s+you\s+do|who\s+are\s+you|help)[\s!?.]*$/i;

export function planReActToolCalls(
  request: ValidatedChatRequest,
  options: { isLiveProvider: boolean; allowLiveIntelligence: boolean },
): PlannedToolCall[] {
  const prompt = getLatestUserPrompt(request.messages);
  const trimmed = prompt.trim();

  // Fast exit for greetings and pure conversation recaps (no live lookups for pleasantries).
  if (
    instantKind(request.messages) !== null ||
    GREETING_PATTERN.test(trimmed) ||
    /^(?:hi|hello|hey)(?: kavora)?[.!?]*$/i.test(trimmed) ||
    /^\s*(?:please\s+)?(?:summarize|summarise|recap)\b/i.test(trimmed)
  ) {
    return [];
  }

  const userIndex = request.messages.findLastIndex(({ role }) => role === 'user');
  const history = request.messages
    .slice(0, userIndex < 0 ? 0 : userIndex)
    .filter(({ role }) => role !== 'system');
  const followUp =
    history.length > 0 &&
    (isFollowUp(prompt) ||
      /\b(?:in (?:python|javascript|typescript) instead|first occurrence|last occurrence|descending order)\b/i.test(
        prompt,
      ));
  const previous = history.findLast(({ role }) => role === 'user')?.content ?? '';
  const context = followUp ? `${prompt}\n${previous}` : prompt;

  // Preserve fast offline code synthesis without extra network calls for built-in algorithm implementations.
  const wantsBuiltInAlgorithm =
    !options.isLiveProvider &&
    /\b(?:write|implement|generate|code|function|script|convert|rewrite|do that)\b/i.test(
      context,
    ) &&
    Boolean(codeForPrompt(context, codeLanguage(context)));
  if (wantsBuiltInAlgorithm) {
    return [];
  }

  const planned: PlannedToolCall[] = [];

  // 1. Deterministic calculation, statistics, latency/SLO, or token cost solver
  const calcInput = extractCalculateInput(prompt);
  if (calcInput) {
    planned.push({
      tool: 'calculate_and_verify',
      input: calcInput as Record<string, unknown>,
      rationale:
        'Verify mathematical, statistical, latency, or token-cost equations deterministically.',
    });
  }

  // 2. Static code structure, complexity, security risk, and production refactoring analyzer
  const codeInput = extractAnalyzeCodeInput(prompt);
  if (codeInput) {
    planned.push({
      tool: 'analyze_code_structure',
      input: codeInput as unknown as Record<string, unknown>,
      rationale:
        'Extract symbols, cyclomatic complexity, security risks, and refactored production code.',
    });
  }

  // In live BYOK/env provider mode, keep upstream LLM turns clean unless explicit computation/code tools matched,
  // and never invoke outbound public intelligence fetches that would compete with upstream fetch streams.
  // The built-in default live lane opts into tool grounding, so it still plans knowledge and research lookups.
  if (options.isLiveProvider && !options.allowLiveIntelligence) {
    return planned;
  }

  // Preserve existing runtime TypeError diagnostic path when no code block was supplied for refactoring.
  if (
    !codeInput &&
    /\b(?:debug|exception|failing|not working|TypeError|stack trace)\b/i.test(context)
  ) {
    return planned;
  }

  // 3. Server-side technical reference index lookup
  const knowledgeProbe = queryKnowledgeIndex({ query: context, limit: 3 });
  if (knowledgeProbe.entries.length > 0 && knowledgeProbe.entries[0]!.relevanceScore >= 24) {
    planned.push({
      tool: 'query_knowledge_index',
      input: { query: compactPrompt(context, 240), limit: 3 },
      rationale: 'Retrieve ranked server-side architectural & engineering reference principles.',
    });
  }

  // 4. Live public intelligence & research grounding when factual/research context is needed
  const hasResearchIntent =
    /\b(?:what\s+is|what\s+are|who\s+is|how\s+does|how\s+do|explain|research|overview|tell\s+me\s+about|compare|architecture|consensus|protocol|theorem|wikipedia|live\s+intelligence|strategy)\b/i.test(
      context,
    );
  const needsFallbackGrounding =
    planned.length === 0 &&
    !knownExplanation(context) &&
    !/\b(?:write|implement|generate)\b/i.test(context);

  if ((hasResearchIntent || needsFallbackGrounding) && !codeInput) {
    planned.push({
      tool: 'fetch_live_intelligence',
      input: {
        query: compactPrompt(followUp && previous ? previous : prompt, 180),
        ...(options.allowLiveIntelligence ? {} : { offlineOnly: true }),
      },
      rationale:
        'Ground factual context via public intelligence API with 3000ms timeout & fallback.',
    });
  }

  return planned;
}

export function summarizeToolExecution(tool: ServerToolName, output: unknown): string {
  if (tool === 'calculate_and_verify') {
    const typed = output as CalculateAndVerifyOutput;
    return typed.summary || 'Verified numerical calculation.';
  }
  if (tool === 'analyze_code_structure') {
    const typed = output as AnalyzeCodeStructureOutput;
    return typed.summary;
  }
  if (tool === 'query_knowledge_index') {
    const typed = output as QueryKnowledgeIndexOutput;
    return typed.entries.length > 0
      ? `Matched ${typed.entries.length} reference(s); top="${typed.entries[0]!.title}" (${typed.entries[0]!.relevanceScore}/100).`
      : 'Queried knowledge index (0 high-confidence matches).';
  }
  const typed = output as LiveIntelligenceResult;
  return `Retrieved "${typed.normalizedTopic}" via ${typed.mode} (${typed.sources.length} source).`;
}

