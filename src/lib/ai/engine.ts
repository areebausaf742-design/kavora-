import { KAVORA_SYSTEM_PROMPT, MODEL_PROFILES } from '@/config/persona';
import type {
  ChatMessage,
  ChatRequest,
  ChatStreamEvent,
  EngineMode,
  ModelId,
} from '@/lib/ai/types';

type ProviderName = 'openai' | 'anthropic' | 'gemini';
type ProviderRole = 'user' | 'assistant';

interface ProviderCredentials {
  name: ProviderName;
  apiKey: string;
}

interface ProviderMessage {
  role: ProviderRole;
  content: string;
}

interface ProviderUsage {
  promptTokens?: number;
  completionTokens?: number;
}

export interface ChatEngineOptions {
  signal?: AbortSignal;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const PROVIDER_MODELS: Record<ProviderName, Record<ModelId, string>> = {
  openai: {
    kavora: 'gpt-4.1-mini',
    'kavora-pro': 'gpt-4.1',
    'kavora-light': 'gpt-4.1-nano',
  },
  anthropic: {
    kavora: 'claude-haiku-4-5',
    'kavora-pro': 'claude-sonnet-4-5',
    'kavora-light': 'claude-haiku-4-5',
  },
  gemini: {
    kavora: 'gemini-2.5-flash',
    'kavora-pro': 'gemini-2.5-pro',
    'kavora-light': 'gemini-2.5-flash-lite',
  },
};

const MARKDOWN_FENCE = '`'.repeat(3);

let artifactSequence = 0;

function getProviderCredentials(): ProviderCredentials | undefined {
  const providers: Array<[ProviderName, string | undefined]> = [
    ['openai', process.env.OPENAI_API_KEY],
    ['anthropic', process.env.ANTHROPIC_API_KEY],
    ['gemini', process.env.GEMINI_API_KEY],
  ];

  for (const [name, candidate] of providers) {
    const apiKey = candidate?.trim();
    if (apiKey) return { name, apiKey };
  }

  return undefined;
}

export function getEngineMode(): EngineMode {
  return getProviderCredentials() ? 'live' : 'synthesizer';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberFrom(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function systemPromptFor(request: ChatRequest): string {
  if (!request.extendedThinking) return KAVORA_SYSTEM_PROMPT;
  return `${KAVORA_SYSTEM_PROMPT}\n\nFor this request, do a more thorough private analysis of the relevant constraints, alternatives, and edge cases. Present the useful conclusions and trade-offs, not hidden chain-of-thought.`;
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
    normalized.push({ role: 'user', content: 'Please help with my request.' });
  return normalized;
}

function buildProviderRequest(
  credentials: ProviderCredentials,
  request: ChatRequest,
): { url: string; headers: HeadersInit; body: string } {
  const profile = MODEL_PROFILES[request.modelId];
  const model = PROVIDER_MODELS[credentials.name][request.modelId];
  const messages = toProviderMessages(request.messages);
  const systemPrompt = systemPromptFor(request);

  if (credentials.name === 'openai') {
    return {
      url: 'https://api.openai.com/v1/chat/completions',
      headers: {
        Authorization: `Bearer ${credentials.apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'system', content: systemPrompt }, ...messages],
        max_tokens: profile.maxTokens,
        temperature: profile.temperature,
        stream: true,
        stream_options: { include_usage: true },
      }),
    };
  }

  if (credentials.name === 'anthropic') {
    return {
      url: 'https://api.anthropic.com/v1/messages',
      headers: {
        'x-api-key': credentials.apiKey,
        'anthropic-version': '2023-06-01',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify({
        model,
        system: systemPrompt,
        messages,
        max_tokens: profile.maxTokens,
        temperature: profile.temperature,
        stream: true,
      }),
    };
  }

  return {
    url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`,
    headers: {
      'x-goog-api-key': credentials.apiKey,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: systemPrompt }] },
      contents: messages.map((message) => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: message.content }],
      })),
      generationConfig: {
        maxOutputTokens: profile.maxTokens,
        temperature: profile.temperature,
      },
    }),
  };
}

function parseProviderFrame(
  provider: ProviderName,
  eventName: string,
  data: string,
  onDelta: (content: string) => void,
  usage: ProviderUsage,
): void {
  if (data === '[DONE]') return;

  let parsed: unknown;
  try {
    parsed = JSON.parse(data) as unknown;
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;

  if (parsed.error) throw new Error(`${provider} reported a streaming error.`);

  if (provider === 'openai') {
    const choices = parsed.choices;
    if (Array.isArray(choices) && isRecord(choices[0])) {
      const delta = choices[0].delta;
      if (isRecord(delta)) {
        if (typeof delta.content === 'string') onDelta(delta.content);
        else if (Array.isArray(delta.content)) {
          for (const part of delta.content) {
            if (isRecord(part) && typeof part.text === 'string') onDelta(part.text);
          }
        }
      }
    }

    if (isRecord(parsed.usage)) {
      usage.promptTokens = numberFrom(parsed.usage.prompt_tokens) ?? usage.promptTokens;
      usage.completionTokens = numberFrom(parsed.usage.completion_tokens) ?? usage.completionTokens;
    }
    return;
  }

  if (provider === 'anthropic') {
    const eventType = typeof parsed.type === 'string' ? parsed.type : eventName;
    if (eventType === 'content_block_delta' && isRecord(parsed.delta)) {
      if (typeof parsed.delta.text === 'string') onDelta(parsed.delta.text);
    }

    if (
      eventType === 'message_start' &&
      isRecord(parsed.message) &&
      isRecord(parsed.message.usage)
    ) {
      usage.promptTokens = numberFrom(parsed.message.usage.input_tokens) ?? usage.promptTokens;
      usage.completionTokens =
        numberFrom(parsed.message.usage.output_tokens) ?? usage.completionTokens;
    }
    if (eventType === 'message_delta' && isRecord(parsed.usage)) {
      usage.completionTokens = numberFrom(parsed.usage.output_tokens) ?? usage.completionTokens;
    }
    return;
  }

  const candidates = parsed.candidates;
  if (Array.isArray(candidates) && isRecord(candidates[0])) {
    const content = candidates[0].content;
    if (isRecord(content) && Array.isArray(content.parts)) {
      for (const part of content.parts) {
        if (isRecord(part) && typeof part.text === 'string') onDelta(part.text);
      }
    }
  }
  if (isRecord(parsed.usageMetadata)) {
    usage.promptTokens = numberFrom(parsed.usageMetadata.promptTokenCount) ?? usage.promptTokens;
    usage.completionTokens =
      numberFrom(parsed.usageMetadata.candidatesTokenCount) ?? usage.completionTokens;
  }
}

function dispatchSseFrame(frame: string, onFrame: (event: string, data: string) => void): void {
  let eventName = 'message';
  const data: string[] = [];

  for (const line of frame.split('\n')) {
    if (!line || line.startsWith(':')) continue;
    const separator = line.indexOf(':');
    const field = separator < 0 ? line : line.slice(0, separator);
    const value = separator < 0 ? '' : line.slice(separator + 1).replace(/^ /, '');

    if (field === 'event') eventName = value;
    else if (field === 'data') data.push(value);
  }

  if (data.length > 0) onFrame(eventName, data.join('\n'));
}

async function consumeProviderStream(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onFrame: (event: string, data: string) => void,
): Promise<void> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  const dispatchAvailableFrames = (flush: boolean) => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let separator = buffer.indexOf('\n\n');

    while (separator >= 0) {
      const frame = buffer.slice(0, separator);
      buffer = buffer.slice(separator + 2);
      if (frame.trim()) dispatchSseFrame(frame, onFrame);
      separator = buffer.indexOf('\n\n');
    }

    if (flush && buffer.trim()) {
      dispatchSseFrame(buffer, onFrame);
      buffer = '';
    }
  };

  try {
    while (true) {
      if (signal.aborted) throw new Error('The streaming request was aborted.');
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      dispatchAvailableFrames(false);
    }

    buffer += decoder.decode();
    dispatchAvailableFrames(true);
  } finally {
    reader.releaseLock();
  }
}

async function streamFromProvider(
  credentials: ProviderCredentials,
  request: ChatRequest,
  signal: AbortSignal,
  fetchImpl: typeof fetch,
  onDelta: (content: string) => void,
): Promise<ProviderUsage> {
  const providerRequest = buildProviderRequest(credentials, request);
  const response = await fetchImpl(providerRequest.url, {
    method: 'POST',
    headers: providerRequest.headers,
    body: providerRequest.body,
    signal,
  });

  if (!response.ok) {
    // Do not surface provider response bodies, which can contain account or request details.
    throw new Error(`${credentials.name} request failed with status ${response.status}.`);
  }
  if (!response.body) throw new Error(`${credentials.name} did not return a stream.`);

  const usage: ProviderUsage = {};
  await consumeProviderStream(response.body, signal, (event, data) =>
    parseProviderFrame(credentials.name, event, data, onDelta, usage),
  );
  return usage;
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

function getPromptTopic(request: ChatRequest, prompt: string): string {
  if (!isFollowUp(prompt)) return compactPrompt(prompt);

  const previousUserPrompts = request.messages
    .filter((message) => message.role === 'user')
    .slice(0, -1);
  const previousPrompt = previousUserPrompts.at(-1)?.content;
  if (!previousPrompt) return compactPrompt(prompt);

  return `${compactPrompt(previousPrompt, 130)} (follow-up: ${compactPrompt(prompt, 70)})`;
}

function codeLanguage(prompt: string): 'typescript' | 'javascript' | 'python' {
  if (/\bpython\b|\bpy\b/i.test(prompt)) return 'python';
  if (/\bjavascript\b|\bnode(?:\.js)?\b|\bjs\b/i.test(prompt)) return 'javascript';
  return 'typescript';
}

function codeForPrompt(prompt: string, language: 'typescript' | 'javascript' | 'python'): string {
  const lowerPrompt = prompt.toLowerCase();

  if (/\bbinary\s+search\b/.test(lowerPrompt)) {
    if (language === 'python') {
      return `def binary_search(sorted_values: list[int], target: int) -> int:\n    low, high = 0, len(sorted_values) - 1\n\n    while low <= high:\n        middle = low + (high - low) // 2\n        value = sorted_values[middle]\n        if value == target:\n            return middle\n        if value < target:\n            low = middle + 1\n        else:\n            high = middle - 1\n\n    return -1`;
    }
    if (language === 'javascript') {
      return `export function binarySearch(sortedValues, target) {\n  let low = 0;\n  let high = sortedValues.length - 1;\n\n  while (low <= high) {\n    const middle = low + Math.floor((high - low) / 2);\n    const value = sortedValues[middle];\n    if (value === target) return middle;\n    if (value < target) low = middle + 1;\n    else high = middle - 1;\n  }\n\n  return -1;\n}`;
    }
    return `export function binarySearch(sortedValues: readonly number[], target: number): number {\n  let low = 0;\n  let high = sortedValues.length - 1;\n\n  while (low <= high) {\n    const middle = low + Math.floor((high - low) / 2);\n    const value = sortedValues[middle];\n    if (value === target) return middle;\n    if (value < target) low = middle + 1;\n    else high = middle - 1;\n  }\n\n  return -1;\n}`;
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

  if (/\breact\b|\bcomponent\b/.test(lowerPrompt)) {
    return `type EmptyStateProps = {\n  title: string;\n  description?: string;\n};\n\nexport function EmptyState({ title, description }: EmptyStateProps) {\n  return (\n    <section aria-label={title}>\n      <h2>{title}</h2>\n      {description ? <p>{description}</p> : null}\n    </section>\n  );\n}`;
  }

  if (/\bapi\b|\bendpoint\b|\broute handler\b/.test(lowerPrompt)) {
    return `import { NextResponse } from 'next/server';\n\nexport async function POST(request: Request) {\n  let body: unknown;\n  try {\n    body = await request.json();\n  } catch {\n    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 });\n  }\n\n  if (typeof body !== 'object' || body === null || Array.isArray(body)) {\n    return NextResponse.json({ error: 'Expected a JSON object.' }, { status: 400 });\n  }\n\n  // Validate the request shape and apply authorization before side effects.\n  return NextResponse.json({ ok: true });\n}`;
  }

  if (language === 'python') {
    return `def run_task(value: str) -> str:\n    """A small, validated starting point for the requested task."""\n    normalized = value.strip()\n    if not normalized:\n        raise ValueError("value is required")\n\n    # Replace this transformation with the task's domain-specific rules.\n    return normalized`;
  }
  if (language === 'javascript') {
    return `export function runTask(value) {\n  if (typeof value !== 'string' || value.trim() === '') {\n    throw new TypeError('value must be a non-empty string');\n  }\n\n  // Replace this transformation with the task's domain-specific rules.\n  return value.trim();\n}`;
  }
  return `export function runTask(value: string): string {\n  const normalized = value.trim();\n  if (!normalized) {\n    throw new TypeError('value must be a non-empty string');\n  }\n\n  // Replace this transformation with the task's domain-specific rules.\n  return normalized;\n}`;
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
function summarizeConversation(messages: ChatMessage[]): string {
  const relevantMessages = messages.filter((message) => message.role !== 'system').slice(-6);
  if (relevantMessages.length === 0)
    return 'There is no prior user/assistant conversation to summarize.';

  const summaryLines = relevantMessages.map((message) => {
    const role = message.role === 'assistant' ? 'Assistant' : 'User';
    const firstSentence = compactPrompt(
      message.content.split(/(?<=[.!?])\s+/)[0] ?? message.content,
      180,
    );
    return `- **${role}:** ${firstSentence}`;
  });

  return `## Conversation summary\n\n${summaryLines.join('\n')}`;
}

function synthesizeLocally(request: ChatRequest): { response: string; reasoningSteps: string[] } {
  const prompt = getLatestUserPrompt(request.messages);
  const topic = getPromptTopic(request, prompt);
  const reasoningSteps = [
    'Identifying the request and the most relevant conversation context.',
    'Choosing a response structure that fits the request.',
    request.extendedThinking
      ? 'Checking assumptions, trade-offs, and edge cases before responding.'
      : 'Checking the response for clarity and a concrete next step.',
  ];

  if (/\b(summarize|summarise|summary|recap)\b/i.test(prompt)) {
    return { response: summarizeConversation(request.messages), reasoningSteps };
  }

  if (/\b(hi|hello|hey|good morning|good afternoon)\b/i.test(prompt.trim())) {
    return {
      response: `Hi! I'm Kavora. Tell me what you're working on, and I'll help you turn it into a clear answer, plan, or implementation.`,
      reasoningSteps,
    };
  }

  const isDebugging =
    /\b(debug|bug|broken|error|exception|fails?|failing|stack trace|not working)\b/i.test(prompt);
  if (isDebugging) {
    let likelyCause =
      'The prompt does not include enough runtime detail to identify a single root cause. Start with the exact failing input, the full error, and the first application frame in the stack trace.';
    if (/cannot read propert|undefined|null/i.test(prompt)) {
      likelyCause =
        'The error points to a value being null or undefined at the point of property access. Trace where that value is created, then validate the boundary before reading from it.';
    } else if (/401|unauthori[sz]ed|403|forbidden/i.test(prompt)) {
      likelyCause =
        'The response indicates an authentication or authorization boundary. Verify the credential is present in the server runtime, has the required scope, and is sent only to the intended service.';
    } else if (/timeout|timed out|failed to fetch|network/i.test(prompt)) {
      likelyCause =
        'The failure suggests a network or timeout path. Check the target URL, connectivity, request deadline, and whether cancellation or a proxy is interrupting the call.';
    }

    return {
      response: `## Triage for: ${topic}\n\n${likelyCause}\n\n## Next checks\n1. Reproduce the issue with the smallest failing input.\n2. Capture the complete error and relevant request or state immediately before it fails.\n3. Check the boundary condition first, then add a regression test for the fix.\n\nShare the stack trace and the smallest relevant code sample for a more specific diagnosis.`,
      reasoningSteps,
    };
  }

  const isPlanning = /\b(plan|roadmap|strategy|steps|schedule|organize|organise|approach)\b/i.test(
    prompt,
  );
  if (isPlanning) {
    const securityFocus = /\b(auth|security|secure|permission|privacy)\b/i.test(prompt);
    const focusLine = securityFocus
      ? 'Treat authorization, data minimization, and auditability as acceptance criteria from the first milestone.'
      : 'Set one measurable outcome and a small review point for each milestone.';
    return {
      response: `## Plan for: ${topic}\n\n1. **Define the outcome.** Write down the user-visible result, constraints, and what is explicitly out of scope.\n2. **Build a thin vertical slice.** Prove the riskiest end-to-end path before expanding the feature set.\n3. **Validate behavior.** Add representative success, failure, and boundary cases; agree on an observable success metric.\n4. **Harden and deliver.** Review failure handling, accessibility, and operational needs before rollout.\n\n**First milestone:** produce a small working version that exercises the main path. ${focusLine}`,
      reasoningSteps,
    };
  }

  const isComparison = /\b(compare|comparison|versus|\bvs\.?\b|difference between)\b/i.test(prompt);
  if (isComparison) {
    return {
      response: `## Comparison framework\n\nFor **${topic}**, compare the options against the same requirements rather than choosing by feature count alone:\n\n| Criterion | What to check |\n| --- | --- |\n| Fit | Does it meet the required use cases and constraints? |\n| Complexity | What must the team build, operate, and maintain? |\n| Risk | What are the failure modes, security boundaries, and lock-in costs? |\n| Evidence | Can a small prototype validate the key assumption? |\n\nChoose the option that satisfies the must-haves with the lowest total operational cost. If you share the two options and your constraints, I can make the comparison specific.`,
      reasoningSteps,
    };
  }

  const isCodeRequest =
    /\b(write|create|implement|generate|build|code|snippet|function|component|endpoint|route handler|script)\b/i.test(
      prompt,
    );
  if (isCodeRequest) {
    const language = codeLanguage(prompt);
    const code = codeForPrompt(prompt, language);
    const topicLabel = compactPrompt(topic, 150);
    const response = `## Implementation\n\nHere is a ${language} starting point for **${topicLabel}**. It includes basic input checks; adapt the domain-specific behavior and constraints before shipping.\n\n${MARKDOWN_FENCE}${language}\n${code}\n${MARKDOWN_FENCE}\n\n## Production checks\n\n- Add tests for expected inputs, invalid inputs, and boundary cases.\n- Confirm the data contract and authorization rules at the boundary.\n- Replace any starter behavior with the exact requirements for your use case.`;
    return { response, reasoningSteps };
  }

  const explanation = knownExplanation(prompt);
  if (explanation) {
    return {
      response: `## ${topic}\n\n${explanation}${request.extendedThinking ? '\n\n## Practical check\n\nVerify the input assumptions and measure the actual behavior under representative load before selecting an optimization.' : ''}`,
      reasoningSteps,
    };
  }

  if (
    /\?$/.test(prompt.trim()) ||
    /\b(explain|what is|what are|how does|how do|why)\b/i.test(prompt)
  ) {
    return {
      response: `## A first-principles way to approach this\n\nFor **${topic}**, start by making four things explicit:\n\n1. **Outcome:** what should be true when the task is complete?\n2. **Inputs and constraints:** what data, environment, and limits shape the solution?\n3. **Mechanism:** what is the simplest process that turns those inputs into the outcome?\n4. **Verification:** what observable test would prove it works, including an edge case?\n\nI can make this concrete if you share the relevant context, constraints, or an example input and expected result.${request.extendedThinking ? '\n\nFor a deeper pass, compare at least two implementation paths and include their failure modes and operational cost.' : ''}`,
      reasoningSteps,
    };
  }

  const contextMessages = request.messages.filter((message) => message.role !== 'system').slice(-3);
  const contextNote =
    contextMessages.length > 1
      ? `\n\nI’m using the recent conversation as context (${contextMessages.length} user/assistant messages).`
      : '';
  return {
    response: `## Starting point\n\nI’ve interpreted your request as **${topic}**. A useful next move is to make the desired outcome and its constraints explicit, then work through the smallest testable step.\n\n**Next step:** share an example of the input, expected result, or decision you need to make, and I can turn this into a specific answer.${contextNote}`,
    reasoningSteps,
  };
}

/** Create an SSE stream for a validated request, using a configured provider or local fallback. */
export function createChatStream(
  request: ChatRequest,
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
        const serializedPrompt = request.messages.map((message) => message.content).join('\n');
        let finalText = '';
        let mode: EngineMode = 'synthesizer';
        let providerUsage: ProviderUsage = {};

        try {
          const credentials = getProviderCredentials();
          if (credentials) {
            mode = 'live';
            emit({ type: 'reasoning', step: 'Preparing the request for the selected live model.' });
            try {
              providerUsage = await streamFromProvider(
                credentials,
                request,
                abortController.signal,
                options.fetchImpl ?? fetch,
                (content) => {
                  finalText += content;
                  emit({ type: 'delta', content });
                },
              );

              if (!finalText.trim()) {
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

          const promptTokens = providerUsage.promptTokens ?? estimateTokens(serializedPrompt);
          const completionTokens = providerUsage.completionTokens ?? estimateTokens(finalText);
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
