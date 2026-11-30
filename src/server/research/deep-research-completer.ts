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
 *   1. BYOK headers (`x-kavora-provider` / `x-kavora-api-key` / …), exactly as chat resolves them.
 *   2. Server environment keys — only when `KAVORA_SERVER_PROVIDERS` is not `off`;
 *      honors `KAVORA_DEEP_RESEARCH_PROVIDER` / `KAVORA_DEEP_RESEARCH_MODEL` overrides.
 *   3. The keyless built-in live model (outside unit tests, unless explicitly enabled).
 *   4. Otherwise null — the engine degrades to its deterministic offline brief.
 */
import {
  isBuiltInLiveEnabled,
  providers,
  resolveConnection,
  streamBuiltInFreeProvider,
  streamProvider,
  type Connection,
} from '@/lib/ai/provider-client';
import { isServerProvidersEnabled } from '@/lib/ai/rate-limit';
import type { DeepResearchComplete, DeepResearchMessage } from './deep-research-engine';

const MAX_COMPLETION_CHARACTERS = 24_000;

function resolveServerConnection(): Connection | null {
  if (!isServerProvidersEnabled()) return null;
  const preferred = process.env.KAVORA_DEEP_RESEARCH_PROVIDER?.trim();
  const entries = Object.entries(providers) as Array<[
    keyof typeof providers,
    (typeof providers)[keyof typeof providers],
  ]>;
  const ordered = preferred
    ? entries.filter(([name]) => name === preferred).concat(entries.filter(([name]) => name !== preferred))
    : entries;
  for (const [provider, config] of ordered) {
    const apiKey = process.env[config.env]?.trim();
    if (!apiKey) continue;
    const model = process.env.KAVORA_DEEP_RESEARCH_MODEL?.trim() || config.models[0];
    return { provider, model, apiKey };
  }
  return null;
}

export interface DeepResearchCompleterOptions {
  fetchImpl?: typeof fetch;
  /** Test hook: resolve the lane from raw env instead of process.env. */
  env?: Record<string, string | undefined>;
}

/**
 * Build the completer for one request, or null when no model lane is available.
 * BYOK always wins over server keys; the keyless built-in lane is only used
 * outside the unit-test runtime unless `x-kavora-default-live: true` is sent.
 */
export function createDeepResearchCompleter(
  headers: Headers,
  deps: DeepResearchCompleterOptions = {},
): DeepResearchComplete | null {
  const fetchImpl = deps.fetchImpl;
  const byok = resolveConnection(headers);
  const server = byok ? null : resolveServerConnection();
  const connection = byok ?? server;
  const builtIn = !connection && isBuiltInLiveEnabled(headers);
  if (!connection && !builtIn) return null;

  return async (messages, { maxTokens, temperature, signal, onDelta }) => {
    let text = '';
    const append = (chunk: string) => {
      if (text.length >= MAX_COMPLETION_CHARACTERS) return;
      text += chunk;
      onDelta?.(chunk);
    };
    if (connection) {
      for await (const chunk of streamProvider(connection, messages as Parameters<typeof streamProvider>[1], signal, {
        maxOutputTokens: maxTokens,
        ...(temperature === undefined ? {} : { temperature }),
        ...(fetchImpl ? { fetchImpl } : {}),
      })) {
        append(chunk);
        if (signal?.aborted) break;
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
    for await (const chunk of streamBuiltInFreeProvider(turns, '', signal, {
      ...(fetchImpl ? { fetchImpl } : {}),
    })) {
      append(chunk);
      if (signal?.aborted) break;
    }
    return text;
  };
}
