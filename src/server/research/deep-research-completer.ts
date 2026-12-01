/**
 * Provider completer for Deep Research.
 *
 * Deep Research needs non-streaming JSON-ish completions with live deltas that
 * can be forwarded to the client. Rather than duplicate the provider plumbing,
 * this reuses Kavora's streaming provider client (`streamProvider` for BYOK /
 * server-env connections and the keyless built-in lane via
 * `streamBuiltInFreeProvider`) and folds the chunks into a single string.
 *
 * Lane resolution order:
 *   1. Configured deep-research synthesis model
 *      (`KAVORA_DEEP_RESEARCH_PROVIDER` / `KAVORA_DEEP_RESEARCH_MODEL` plus the
 *      provider's server API key).
 *   2. The user's actual chat model/provider, passed as `providerConfig` by the
 *      client (or as `x-kavora-*` headers), including its BYOK key.
 *   3. The keyless built-in live model (outside unit tests, unless explicitly enabled).
 *
 * When a lane fails before emitting any content, the next lane is tried. A
 * failure after partial content is surfaced so the engine can report an honest
 * synthesis error instead of presenting incomplete markdown as a brief.
 */
import {
  ProviderHttpError,
  isApiKey,
  isBuiltInLiveEnabled,
  isModel,
  isProvider,
  providers,
  streamBuiltInFreeProvider,
  streamProvider,
  type Connection,
  type Provider,
} from '@/lib/ai/provider-client';
import { isServerProvidersEnabled } from '@/lib/ai/rate-limit';
import type { DeepResearchComplete, DeepResearchMessage } from './deep-research-engine';

const MAX_COMPLETION_CHARACTERS = 24_000;

export type SynthesisFailureKind =
  | 'missing_api_key'
  | 'authentication'
  | 'invalid_model'
  | 'timeout'
  | 'empty_response'
  | 'network_error'
  | 'provider_unavailable';

/** A classified synthesis failure. Messages never contain secrets. */
export class DeepResearchSynthesisError extends Error {
  readonly kind: SynthesisFailureKind;
  readonly provider?: string;
  readonly model?: string;
  readonly status?: number;

  constructor(
    kind: SynthesisFailureKind,
    message: string,
    details: { provider?: string; model?: string; status?: number } = {},
  ) {
    super(message);
    this.name = 'DeepResearchSynthesisError';
    this.kind = kind;
    this.provider = details.provider;
    this.model = details.model;
    this.status = details.status;
  }
}

export interface DeepResearchProviderConfig {
  provider?: string;
  apiKey?: string;
  upstreamModel?: string;
}

/** Observable synthesis outcome the engine needs in order to be honest. */
export interface SynthesisMeta {
  /** Lane label that produced the text, e.g. `chat provider (openai/gpt-4.1-mini)`. */
  lane: string;
  /** True when the provider stopped because it hit the output cap. */
  truncated: boolean;
}

export interface DeepResearchCompleterOptions {
  fetchImpl?: typeof fetch;
  /** Test hook: resolve the lane from raw env instead of process.env. */
  env?: Record<string, string | undefined>;
  /** The user's actual chat model/provider, as sent with the chat request body. */
  providerConfig?: DeepResearchProviderConfig;
  /** Test hook: receives sanitized diagnostic lines (no credentials). */
  logger?: (message: string) => void;
}

type Env = Record<string, string | undefined>;

interface SynthesisLane {
  id: 'configured-deep-research' | 'chat-provider' | 'built-in-live';
  label: string;
  provider?: Provider;
  model: string;
  apiKey?: string;
  envVar?: string;
}

function readEnv(deps: DeepResearchCompleterOptions): Env {
  return deps.env ?? process.env;
}

function envPresent(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value ? value : undefined;
}

function logLine(deps: DeepResearchCompleterOptions, message: string): void {
  const logger = deps.logger ?? ((line: string) => console.warn(line));
  logger(`[deep-research] ${message}`);
}

function configuredDeepResearchLane(
  env: Env,
  deps: DeepResearchCompleterOptions,
): SynthesisLane | null {
  if (!isServerProvidersEnabled(env)) return null;
  const configuredProvider = envPresent(env, 'KAVORA_DEEP_RESEARCH_PROVIDER');
  const configuredModel = envPresent(env, 'KAVORA_DEEP_RESEARCH_MODEL');
  if (!configuredProvider && !configuredModel) return null;

  let provider: Provider | undefined = isProvider(configuredProvider) ? configuredProvider : undefined;
  if (!provider) {
    // A model override without a provider uses the configured primary provider,
    // or the first provider that actually has a server key.
    const primary = envPresent(env, 'KAVORA_PRIMARY_PROVIDER');
    if (isProvider(primary) && envPresent(env, providers[primary].env)) {
      provider = primary;
    } else {
      provider = (Object.keys(providers) as Provider[]).find((name) =>
        Boolean(envPresent(env, providers[name].env)),
      );
    }
  }
  if (!provider) {
    logLine(deps, 'configured deep-research lane has no usable provider API key environment variable.');
    return null;
  }

  const envVar = providers[provider].env;
  const apiKey = envPresent(env, envVar);
  if (!apiKey) {
    logLine(deps, `configured deep-research lane ${provider} is missing ${envVar}.`);
    return null;
  }
  const model = isModel(configuredModel) ? configuredModel! : providers[provider].models[0]!;
  return {
    id: 'configured-deep-research',
    label: `configured deep-research model (${provider}/${model})`,
    provider,
    model,
    apiKey,
    envVar,
  };
}

function chatProviderLane(
  headers: Headers,
  env: Env,
  deps: DeepResearchCompleterOptions,
): SynthesisLane | null {
  const config = deps.providerConfig;
  const rawProvider = config?.provider ?? headers.get('x-kavora-provider') ?? undefined;
  if (!isProvider(rawProvider)) return null;
  const provider = rawProvider;
  const rawModel = config?.upstreamModel ?? headers.get('x-kavora-model') ?? undefined;
  const model = isModel(rawModel) ? rawModel : providers[provider].models[0]!;
  const rawKey = config?.apiKey ?? headers.get('x-kavora-api-key') ?? undefined;
  const envVar = providers[provider].env;
  const serverKey = isServerProvidersEnabled(env) ? envPresent(env, envVar) : undefined;
  const apiKey = isApiKey(rawKey) ? rawKey : serverKey;
  if (!apiKey) {
    logLine(deps, `chat provider lane ${provider} is missing ${envVar}.`);
    return null;
  }
  return {
    id: 'chat-provider',
    label: `chat provider (${provider}/${model})`,
    provider,
    model,
    apiKey,
    envVar,
  };
}

export function resolveSynthesisLanes(
  headers: Headers,
  deps: DeepResearchCompleterOptions = {},
): SynthesisLane[] {
  const env = readEnv(deps);
  const lanes: SynthesisLane[] = [];
  const add = (lane: SynthesisLane | null) => {
    if (!lane) return;
    if (
      lanes.some(
        (existing) =>
          existing.provider === lane.provider &&
          existing.model === lane.model &&
          existing.apiKey === lane.apiKey,
      )
    ) {
      return;
    }
    lanes.push(lane);
  };

  add(configuredDeepResearchLane(env, deps));
  add(chatProviderLane(headers, env, deps));
  if (isBuiltInLiveEnabled(headers)) {
    add({
      id: 'built-in-live',
      label: 'built-in live model',
      model: 'built-in',
    });
  }
  return lanes;
}

/** Map any provider failure onto an explicit, loggable failure class. */
export function classifySynthesisFailure(
  error: unknown,
  lane?: Pick<SynthesisLane, 'provider' | 'model'>,
): DeepResearchSynthesisError {
  if (error instanceof DeepResearchSynthesisError) return error;
  const details = lane ? { provider: lane.provider, model: lane.model } : {};
  if (error instanceof ProviderHttpError) {
    const status = error.status;
    const kind: SynthesisFailureKind =
      status === 401 || status === 403
        ? 'authentication'
        : status === 400 || status === 404 || status === 422
          ? 'invalid_model'
          : status === 408 || status === 504
            ? 'timeout'
            : 'provider_unavailable';
    return new DeepResearchSynthesisError(kind, error.message, { ...details, status });
  }
  const name = typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : '';
  if (name === 'TimeoutError') {
    return new DeepResearchSynthesisError('timeout', 'Provider timed out.', details);
  }
  if (error instanceof TypeError) {
    return new DeepResearchSynthesisError('network_error', 'Provider network request failed.', details);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/no text|empty response|returned no/i.test(message)) {
    return new DeepResearchSynthesisError('empty_response', 'Provider returned an empty response.', details);
  }
  return new DeepResearchSynthesisError('provider_unavailable', 'Provider did not complete.', details);
}

async function runLane(
  lane: SynthesisLane,
  messages: DeepResearchMessage[],
  options: {
    maxTokens: number;
    temperature?: number;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    onDelta?: (chunk: string) => void;
    onFinish?: (reason: 'length' | 'stop' | 'other') => void;
  },
  markProduced: () => void,
): Promise<string> {
  let text = '';
  const append = (chunk: string) => {
    if (text.length >= MAX_COMPLETION_CHARACTERS) return;
    text += chunk;
    if (chunk.trim()) markProduced();
    options.onDelta?.(chunk);
  };

  if (lane.provider && lane.apiKey) {
    const connection: Connection = { provider: lane.provider, model: lane.model, apiKey: lane.apiKey };
    for await (const chunk of streamProvider(
      connection,
      messages as Parameters<typeof streamProvider>[1],
      options.signal,
      {
        maxOutputTokens: options.maxTokens,
        ...(options.temperature === undefined ? {} : { temperature: options.temperature }),
        ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
        ...(options.onFinish ? { onFinish: options.onFinish } : {}),
      },
    )) {
      append(chunk);
      if (options.signal?.aborted) break;
    }
    return text;
  }

  // Keyless built-in lane: no system field, so fold it into the first user turn.
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns: DeepResearchMessage[] = messages
    .filter((m) => m.role !== 'system')
    .map((m) => ({ role: m.role, content: m.content }));
  if (system && turns.length > 0) {
    turns[0] = { role: 'user', content: `${system}\n\n${turns[0]!.content}` };
  }
  for await (const chunk of streamBuiltInFreeProvider(turns, '', options.signal, {
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  })) {
    append(chunk);
    if (options.signal?.aborted) break;
  }
  return text;
}

/**
 * Build the completer for one request, or null when no model lane is available.
 * The returned completer walks the resolved lanes in priority order and only
 * falls through when a provider fails before producing any content.
 *
 * `onSynthesisMeta` receives the lane and whether the provider hit its output
 * cap, so the engine can report a truncated or interrupted brief honestly
 * instead of presenting it as a finished report.
 */
export function createDeepResearchCompleter(
  headers: Headers,
  deps: DeepResearchCompleterOptions = {},
  onSynthesisMeta?: (meta: SynthesisMeta) => void,
): DeepResearchComplete | null {
  const lanes = resolveSynthesisLanes(headers, deps);
  if (lanes.length === 0) {
    logLine(
      deps,
      'no synthesis model configured. Provide providerConfig/x-kavora-* headers, or set KAVORA_DEEP_RESEARCH_PROVIDER plus its provider API key (OPENAI_API_KEY, ANTHROPIC_API_KEY, GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY).',
    );
    return null;
  }

  return async (messages, options) => {
    let lastFailure: DeepResearchSynthesisError | null = null;
    for (const lane of lanes) {
      if (options.signal?.aborted) {
        throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
      }
      let produced = false;
      let truncated = false;
      try {
        const text = await runLane(
          lane,
          messages,
          {
            maxTokens: options.maxTokens,
            temperature: options.temperature,
            signal: options.signal,
            ...(deps.fetchImpl ? { fetchImpl: deps.fetchImpl } : {}),
            onDelta: options.onDelta,
            onFinish: (reason) => {
              if (reason === 'length') truncated = true;
            },
          },
          () => {
            produced = true;
          },
        );
        if (!text.trim()) {
          throw new DeepResearchSynthesisError(
            'empty_response',
            'Provider returned an empty response.',
            { provider: lane.provider, model: lane.model },
          );
        }
        onSynthesisMeta?.({ lane: lane.label, truncated });
        return text;
      } catch (error) {
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new DOMException('Aborted', 'AbortError');
        }
        // A provider that stalls without emitting a token wastes the whole run if
        // it is allowed to burn its 55 s total ceiling before the next lane gets
        // a turn. Treat "no content after this long" as a lane failure so the
        // fallback lane still gets a chance to write the brief.
        const stalled = isSilentTimeout(error, produced);
        const failure = classifySynthesisFailure(stalled ? new TypeError('Provider stalled before streaming.') : error, lane);
        lastFailure = failure;
        const envNote = failure.kind === 'missing_api_key' && lane.envVar ? ` (${lane.envVar})` : '';
        logLine(
          deps,
          `${lane.label} synthesis failed: ${failure.kind}${envNote}; ${produced ? 'partial stream discarded as unsuccessful' : 'trying next lane'}.`,
        );
        // Partial text has already reached the client; retrying another lane would
        // interleave two briefs, so surface the failure honestly instead.
        if (produced) {
          onSynthesisMeta?.({ lane: lane.label, truncated });
          throw failure;
        }
      }
    }
    throw (
      lastFailure ??
      new DeepResearchSynthesisError('provider_unavailable', 'No synthesis provider completed.')
    );
  };
}

/**
 * A watchdog timeout that happened before any content arrived. These are safe
 * to retry on the next lane: nothing has been shown to the user yet.
 */
function isSilentTimeout(error: unknown, produced: boolean): boolean {
  if (produced) return false;
  if (typeof error !== 'object' || error === null) return false;
  const name = (error as { name?: unknown }).name;
  return name === 'TimeoutError' || name === 'AbortError';
}
