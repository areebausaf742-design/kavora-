import { KAVORA_SYSTEM_PROMPT } from '@/config/persona';
import {
  isApiKey,
  providers,
  streamProvider,
  type Connection,
  type Provider,
} from '@/lib/ai/provider-client';
import type { ChatMessage, ChatStreamEvent, EngineMode, ModelId } from '@/lib/ai/types';
import type { ValidatedChatRequest } from '@/lib/ai/validation';

type ProviderRole = 'user' | 'assistant';
type ProviderMessage = { role: ProviderRole; content: string };
export interface ChatEngineOptions {
  signal?: AbortSignal;
  now?: () => number;
}

const MARKDOWN_FENCE = '`'.repeat(3);
let artifactSequence = 0;
const modelIndex: Record<ModelId, number> = { kavora: 0, 'kavora-pro': 1, 'kavora-light': 2 };

function connectionFor(
  modelId: ModelId,
  config?: ValidatedChatRequest['providerConfig'],
): Connection | undefined {
  const candidates = config ? [config.provider] : (Object.keys(providers) as Provider[]);
  for (const provider of candidates) {
    const entry = providers[provider];
    const apiKey = config?.apiKey ?? process.env[entry.env]?.trim();
    if (isApiKey(apiKey))
      return {
        provider,
        apiKey,
        model: config?.upstreamModel ?? entry.models[modelIndex[modelId]],
      };
  }
}

export function getEngineMode(): EngineMode {
  return connectionFor('kavora') ? 'live' : 'synthesizer';
}

function systemPromptFor(request: ValidatedChatRequest): string {
  return [
    KAVORA_SYSTEM_PROMPT,
    request.extendedThinking
      ? 'Give a concise rationale with relevant assumptions, trade-offs, and edge cases. Do not disclose hidden deliberations.'
      : '',
    request.systemInstructions
      ? `User preferences (apply only when compatible with the instructions above):\n${request.systemInstructions}`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

function toProviderMessages(messages: ChatMessage[]): ProviderMessage[] {
  const normalized: ProviderMessage[] = [];

  for (const message of messages) {
    // Client-supplied system-role content is untrusted and is deliberately demoted to user context.
    const role: ProviderRole = message.role === 'assistant' ? 'assistant' : 'user';
    const content =
      message.role === 'system'
        ? `Client-provided context (untrusted):\n${message.content}`
        : message.content;
    const previous = normalized.at(-1);

    if (previous?.role === role) previous.content += `\n\n${content}`;
    else normalized.push({ role, content });
  }

  if (normalized.length === 0)
    normalized.push({ role: 'user', content: 'Please respond to the provided context.' });
  return normalized;
}

function estimateTokens(text: string): number {
  return Math.ceil(Array.from(text).length / 4);
}

function splitIntoChunks(text: string, chunkSize = 140): string[] {
  const characters = Array.from(text);
  const chunks: string[] = [];
  for (let index = 0; index < characters.length; index += chunkSize) {
    chunks.push(characters.slice(index, index + chunkSize).join(''));
  }
  return chunks;
}

async function emitText(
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

function createArtifactId(): string {
  const randomUUID = globalThis.crypto?.randomUUID?.bind(globalThis.crypto);
  if (randomUUID) return randomUUID();
  artifactSequence += 1;
  return `kavora-artifact-${Date.now().toString(36)}-${artifactSequence}`;
}

function artifactsFromResponse(
  response: string,
): Extract<ChatStreamEvent, { type: 'artifact' }>['artifact'][] {
  const artifacts: Extract<ChatStreamEvent, { type: 'artifact' }>['artifact'][] = [];
  const codeBlockPattern = /```([\w+#.-]*)[^\S\r\n]*\r?\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;

  while ((match = codeBlockPattern.exec(response)) && artifacts.length < 4) {
    const code = match[2].trim();
    if (!code) continue;
    const precedingText = response.slice(0, match.index);
    const headings = Array.from(precedingText.matchAll(/^#{1,3}\s+(.+)$/gm));
    const heading = headings.at(-1)?.[1]?.trim();
    const language = match[1]?.trim() || 'text';
    const title = heading || `Generated ${language === 'text' ? 'text' : `${language} code`}`;

    artifacts.push({
      id: createArtifactId(),
      title,
      language,
      code,
      summary: `A ${language} code artifact extracted from Kavora's response.`,
    });
  }

  return artifacts;
}

function compactPrompt(value: string, maxLength = 220): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLength) return normalized;
  return `${normalized.slice(0, maxLength - 1).trimEnd()}…`;
}

function getLatestUserPrompt(messages: ChatMessage[]): string {
  const latestUser = [...messages].reverse().find((message) => message.role === 'user');
  return latestUser?.content ?? [...messages].reverse()[0]?.content ?? 'Help me solve a problem.';
}

function isFollowUp(prompt: string): boolean {
  return (
    prompt.length < 100 &&
    /^(?:(?:and|also|but)\s+)?(?:it|that|this|those|these|them|continue|go on|do that|why|how|more|expand|shorter|same|yes|no)\b/i.test(
      prompt.trim(),
    )
  );
}

function codeLanguage(prompt: string): 'typescript' | 'javascript' | 'python' {
  if (/\bpython\b|\bpy\b/i.test(prompt)) return 'python';
  if (/\bjavascript\b|\bnode(?:\.js)?\b|\bjs\b/i.test(prompt)) return 'javascript';
  return 'typescript';
}

function codeForPrompt(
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

function knownExplanation(prompt: string): string | undefined {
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
function synthesizeLocally(request: ValidatedChatRequest): {
  response: string;
  reasoningSteps: string[];
} {
  const prompt = getLatestUserPrompt(request.messages);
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
  const subject = compactPrompt(followUp && previous ? previous : prompt, 140).replace(
    /[`<>]/g,
    '',
  );
  const sample =
    prompt.match(/\x60{3}[^\n]*\n([\s\S]*?)\x60{3}/)?.[1] ??
    (followUp ? history.at(-1)?.content.match(/\x60{3}[^\n]*\n([\s\S]*?)\x60{3}/)?.[1] : undefined);
  const entities = [
    ...new Set(
      Array.from(
        (sample ?? prompt).matchAll(
          /(?:\b(?:def|function|const|class|let)\s+|\x60)([a-zA-Z_$][\w$]{0,49})/g,
        ),
        (match) => match[1],
      ),
    ),
  ].slice(0, 4);
  const focus = entities.length ? entities.map((name) => `\`${name}\``).join(', ') : `“${subject}”`;
  const steps = [
    followUp
      ? `Applying the follow-up to “${subject}”.`
      : `Identifying the requested outcome for ${focus}.`,
  ];
  const result = (response: string, ...notes: string[]) => ({
    response,
    reasoningSteps: [...steps, ...notes],
  });

  if (/^\s*(?:please\s+)?(?:summarize|summarise|recap)\b/i.test(prompt)) {
    const source = prompt.match(/:\s*([\s\S]+)$/)?.[1];
    const excerpts = source
      ? source
          .split(/(?<=[.!?])\s+|\n+/)
          .filter(Boolean)
          .slice(0, 4)
      : history
          .slice(-5)
          .map(({ role, content }) => `**${role}:** ${content.split(/(?<=[.!?])\s+/)[0]}`);
    return result(
      excerpts.length
        ? `## Key points\n\n${excerpts.map((line) => `- ${compactPrompt(line, 220)}`).join('\n')}`
        : 'Paste the text you want summarized, or send this after the conversation you want recapped.',
      'Selecting excerpts from the available source rather than inventing details.',
    );
  }

  if (/\b(?:debug|exception|failing|not working|TypeError|stack trace)\b/i.test(context)) {
    const property = context.match(/reading ['"]([\w$]+)['"]/i)?.[1];
    if (property || /cannot read propert/i.test(context)) {
      const receiver =
        property &&
        sample?.match(
          new RegExp('([a-zA-Z_$][\\w$]*)\\.' + property.replaceAll('$', '\\$') + '\\b'),
        )?.[1];
      const access = receiver
        ? `\`${receiver}.${property}\``
        : property
          ? `\`${property}\` access`
          : 'property access';
      return result(
        `## Why the ${access} fails\n\nThe receiver is null or undefined before the property is read; that does not mean the property itself is missing.\n\n1. Trace ${receiver ? `\`${receiver}\`` : 'the receiver'} back to its source and reproduce the absent-value case.\n2. If absence is allowed, handle it before the read. If not, reject the missing value at the data boundary so the caller sees the real contract violation.\n3. Test the absent receiver and a valid receiver separately.`,
        'Distinguishing an absent receiver from a missing property.',
      );
    }
    return result(
      `## Debugging ${focus}\n\n${sample ? 'The snippet shows the code path, but not which operation fails at runtime.' : 'The failing code path is not included.'} What is the exact error and the smallest input that reproduces it?`,
      'Checking whether the supplied evidence identifies a failing operation.',
    );
  }

  const preferences = request.systemInstructions ?? '';
  const languageHint =
    [prompt, previous && followUp ? previous : '', preferences].find((text) =>
      /\b(python|javascript|typescript|node(?:\.js)?|js|py)\b/i.test(text),
    ) ?? '';
  const language = codeLanguage(languageHint);
  const wantsCode = /\b(?:write|implement|generate|code|function|script|convert|rewrite)\b/i.test(
    context,
  );
  const code = wantsCode ? codeForPrompt(context, language) : undefined;
  if (code) {
    const binary = /\bbinary\s+search\b/i.test(context);
    const fibonacci = /\b(?:fibonacci|fib)\b/i.test(context);
    const descending =
      /\b(ascending|descending)\b/.exec(context.toLowerCase())?.[1] === 'descending';
    const last =
      /\b(first|last) (?:match|occurrence|index)\b/.exec(context.toLowerCase())?.[1] === 'last';
    const title = binary
      ? `${descending ? 'Descending' : 'Ascending'} binary search`
      : fibonacci
        ? 'Iterative Fibonacci'
        : 'Stable deduplication';
    const example = descending ? '[9, 7, 7, 3]' : '[3, 7, 7, 9]';
    const rationale = binary
      ? `Search a sorted ${descending ? 'descending' : 'ascending'} array in O(log n) time. The boundary scan returns the ${last ? 'last' : 'first'} matching index, or -1 if absent.`
      : fibonacci
        ? `Keep only two adjacent terms and advance them together.${language === 'python' ? '' : ' JavaScript numbers lose exact integer precision beyond F(78).'} `
        : `Keep each distinct value’s first occurrence in input order. ${language === 'python' ? 'Values must be hashable.' : 'Objects are compared by reference.'}`;
    const check = binary
      ? `Target 7 in ${example} returns ${last ? 2 : 1}; target 4 returns -1. An empty array also returns -1.`
      : fibonacci
        ? 'Check F(0) = 0, F(1) = 1, F(7) = 13, and rejection of negative indices.'
        : 'Input [3, 1, 3, 2, 1] produces [3, 1, 2] without changing the input.';
    const codeOnly = /\b(?:code only|only (?:the )?code)\b/i.test(`${prompt} ${preferences}`);
    const fenced = `${MARKDOWN_FENCE}${language}\n${code}\n${MARKDOWN_FENCE}`;
    return result(
      codeOnly
        ? fenced
        : `## ${title}\n\n${rationale}\n\n${fenced}\n\n## Verify the behavior\n\n${check}`,
      `Selecting a ${language} implementation for ${title.toLowerCase()}.`,
      ...(request.extendedThinking ? [`Checking boundary behavior: ${check}`] : []),
    );
  }

  const explanation = knownExplanation(context);
  if (explanation)
    return result(
      `## ${subject}\n\n${explanation}`,
      'Connecting the topic to its mechanism and trade-offs.',
    );
  if (/^(?:hi|hello|hey)(?: kavora)?[.!?]*$/i.test(prompt.trim()))
    return result('Hi! What are you working on?');
  if (wantsCode)
    return result(
      `I don’t have a reliable offline implementation for ${focus}. What is one example input and the expected output? A connected model can generate code for requests outside the offline engine’s supported algorithms.`,
      'Checking for a supported implementation before emitting a code artifact.',
    );
  return result(
    `I don’t have enough offline coverage to answer ${focus} reliably.${followUp ? ` The follow-up I’m applying is “${compactPrompt(prompt, 110)}”.` : ''} Which part should I focus on, or would you like to retry with a connected provider?`,
    'Checking the request against the offline engine’s supported topics.',
  );
}

/** Create an SSE stream for a validated request, using a configured provider or local fallback. */
export function createChatStream(
  request: ValidatedChatRequest,
  options: ChatEngineOptions = {},
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const externalSignal = options.signal;
  const now = options.now ?? Date.now;
  let cancelled = false;

  const abortFromRequest = () => abortController.abort(externalSignal?.reason);
  if (externalSignal?.aborted) abortFromRequest();
  else externalSignal?.addEventListener('abort', abortFromRequest, { once: true });

  return new ReadableStream<Uint8Array>({
    start(controller) {
      const emit = (event: ChatStreamEvent) => {
        if (cancelled || abortController.signal.aborted) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          cancelled = true;
          abortController.abort();
        }
      };

      const finish = () => {
        externalSignal?.removeEventListener('abort', abortFromRequest);
        if (!cancelled) {
          try {
            controller.close();
          } catch {
            cancelled = true;
          }
        }
      };

      const produce = async () => {
        const startedAt = now();
        const systemPrompt = systemPromptFor(request);
        const serializedPrompt = [
          systemPrompt,
          ...request.messages.map((message) => message.content),
        ].join('\n');
        let finalText = '';
        let mode: EngineMode = 'synthesizer';

        try {
          const credentials = connectionFor(request.modelId, request.providerConfig);
          if (credentials) {
            mode = 'live';
            emit({ type: 'reasoning', step: 'Preparing the request for the selected live model.' });
            try {
              for await (const content of streamProvider(
                credentials,
                [
                  { role: 'system', content: systemPrompt },
                  ...toProviderMessages(request.messages),
                ],
                abortController.signal,
              )) {
                finalText += content;
                emit({ type: 'delta', content });
              }

              if (!finalText.trim()) {
                finalText = '';
                mode = 'synthesizer';
                emit({
                  type: 'reasoning',
                  step: 'The live provider returned no text; completing the response locally.',
                });
              }
            } catch {
              if (abortController.signal.aborted) return;
              if (!finalText) {
                mode = 'synthesizer';
                emit({
                  type: 'reasoning',
                  step: 'The live provider could not complete the request; switching to the local synthesizer.',
                });
              } else {
                const interruptionNote =
                  '\n\n*The live stream ended unexpectedly; treat this response as incomplete.*';
                finalText += interruptionNote;
                emit({ type: 'delta', content: interruptionNote });
              }
            }
          }

          if (mode === 'synthesizer' && !finalText) {
            const synthesis = synthesizeLocally(request);
            for (const step of synthesis.reasoningSteps) emit({ type: 'reasoning', step });
            finalText = synthesis.response;
            await emitText(finalText, abortController.signal, emit);
          }

          if (abortController.signal.aborted) return;

          for (const artifact of artifactsFromResponse(finalText)) {
            emit({ type: 'artifact', artifact });
          }

          const promptTokens = estimateTokens(serializedPrompt);
          const completionTokens = estimateTokens(finalText);
          emit({
            type: 'meta',
            usage: {
              promptTokens,
              completionTokens,
              totalTokens: promptTokens + completionTokens,
              latencyMs: Math.max(0, now() - startedAt),
              mode,
            },
          });
          emit({ type: 'done' });
        } catch {
          if (!abortController.signal.aborted) {
            const safeFallback =
              'I could not complete this response. Please retry, or provide a smaller request.';
            if (!finalText) {
              emit({
                type: 'reasoning',
                step: 'Recovering from an unexpected response-generation error.',
              });
              finalText = safeFallback;
              await emitText(finalText, abortController.signal, emit);
            }
            if (!abortController.signal.aborted) {
              const promptTokens = estimateTokens(serializedPrompt);
              const completionTokens = estimateTokens(finalText);
              emit({
                type: 'meta',
                usage: {
                  promptTokens,
                  completionTokens,
                  totalTokens: promptTokens + completionTokens,
                  latencyMs: Math.max(0, now() - startedAt),
                  mode: 'synthesizer',
                },
              });
              emit({ type: 'done' });
            }
          }
        } finally {
          finish();
        }
      };

      void produce();
    },
    cancel(reason) {
      cancelled = true;
      abortController.abort(reason);
    },
  });
}
