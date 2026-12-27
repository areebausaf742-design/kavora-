import { getPinnedModel, MODELS, type ModelDefinition } from '@/lib/models';
import { AI_TIMEOUTS } from '@/lib/ai/timeouts';
import type { SpeedPlan } from '@/lib/ai/speed-router';
import type { EngineMode, ModelId } from '@/lib/ai/types';
import type { ValidatedChatRequest } from '@/lib/ai/validation';
import { extractPdf } from '@/server/attachments/pdf';
import type { PreparedAttachment } from '@/features/attachments/contracts';
import {
  documentedReasoningModel,
  isBuiltInLiveEnabled,
  preferredServerProvider,
  providerApiKeys,
  providers,
  describeProviderFailure,
  supportsDocumentedReasoning,
  supportsDocumentedVision,
  documentedVisionModel,
  VISION_UNSUPPORTED_MESSAGE,
  type Connection,
  type Provider,
} from '@/lib/ai/provider-client';

const LEGACY_MODEL_INDEX: Record<
  Provider,
  Record<'kavora' | 'kavora-pro' | 'kavora-light', number>
> = {
  nvidia: { kavora: 1, 'kavora-pro': 1, 'kavora-light': 0 },
  openai: { kavora: 1, 'kavora-pro': 1, 'kavora-light': 0 },
  anthropic: { kavora: 0, 'kavora-pro': 1, 'kavora-light': 2 },
  gemini: { kavora: 0, 'kavora-pro': 0, 'kavora-light': 2 },
  groq: { kavora: 0, 'kavora-pro': 1, 'kavora-light': 2 },
  openrouter: { kavora: 1, 'kavora-pro': 1, 'kavora-light': 2 },
};
const MODEL_INDEX_BY_PROVIDER = Object.fromEntries(
  (Object.keys(LEGACY_MODEL_INDEX) as Provider[]).map((provider) => [
    provider,
    {
      ...LEGACY_MODEL_INDEX[provider],
      ...Object.fromEntries(MODELS.map((model, index) => [model.id, index])),
    },
  ]),
) as Record<Provider, Record<ModelId, number>>;

/** Safely index into a provider's model catalogue, falling back to index 0. */
function modelAt(provider: Provider, tierIndex: number): string {
  const models = providers[provider].models;
  return models[tierIndex] ?? models[0];
}

function modelAtProfile(provider: Provider, modelId: ModelId): string {
  return modelAt(provider, MODEL_INDEX_BY_PROVIDER[provider][modelId]);
}

/**
 * Model for a provider's degraded (non-reasoning) lane. Prefer the tier model
 * the same request would use without the reasoning requirement; when that is
 * the reasoning model itself, take another catalogue model so a provider that
 * rejects the reasoning parameters can still answer the turn.
 */
function degradedReasoningModel(
  provider: Provider,
  modelId: ModelId,
  reasoningModel?: string,
): string | undefined {
  const preferred = modelAtProfile(provider, modelId);
  if (preferred !== reasoningModel) return preferred;
  return providers[provider].models.find((model) => model !== reasoningModel);
}

export function providerForPickerModel(model: ModelDefinition): Provider {
  return model.provider === 'google' ? 'gemini' : model.provider;
}

/**
 * Deployment environment keys stay server-only. Optional providerConfig.apiKey
 * is the caller's own per-request BYOK credential (already client-known), not a
 * secret distributed by Kavora. Never persist, echo or log either key source.
 * See docs/ARCHITECTURE.md#credential-boundaries-and-byok.
 */
export function resolveProviderConnection(
  modelId: ModelId = 'kavora',
  config?: ValidatedChatRequest['providerConfig'],
  allowServerProviders = true,
  pinSelectedModel = false,
): Connection | undefined {
  const providerNames = Object.keys(providers) as Provider[];
  const selected = MODELS.find((item) => item.id === modelId);
  if (selected && pinSelectedModel) {
    const provider = providerForPickerModel(selected);
    const byok = config?.apiKey?.trim();
    // A picker selection is an exact provider/model pair. A conflicting BYOK
    // configuration must fail closed rather than relabel another model as the
    // one the user selected.
    if (config?.provider && config.provider !== provider) return undefined;
    if (config?.upstreamModel && config.upstreamModel !== selected.apiModelId) return undefined;
    if (byok) return { provider, apiKey: byok, model: selected.apiModelId };
    if (!allowServerProviders) return undefined;
    const apiKey = providerApiKeys(providers[provider].env)[0];
    return apiKey ? { provider, apiKey, model: selected.apiModelId } : undefined;
  }
  if (selected && !config?.apiKey?.trim() && allowServerProviders) {
    const provider = providerForPickerModel(selected);
    const apiKey = process.env[providers[provider].env]?.trim();
    return apiKey ? { provider, apiKey, model: selected.apiModelId } : undefined;
  }
  if (config && config.apiKey?.trim()) {
    return {
      provider: config.provider,
      apiKey: config.apiKey,
      model: config.upstreamModel ?? modelAtProfile(config.provider, modelId),
    };
  }

  if (!allowServerProviders) return undefined;

  const preferred = config?.provider ?? preferredServerProvider();
  const candidates = preferred
    ? [preferred, ...providerNames.filter((provider) => provider !== preferred)]
    : providerNames;

  for (const provider of candidates) {
    const apiKey = process.env[providers[provider].env]?.trim();
    if (apiKey) {
      return {
        provider,
        apiKey,
        model:
          config?.provider === provider && config.upstreamModel
            ? config.upstreamModel
            : modelAtProfile(provider, modelId),
      };
    }
  }
}

/** Native PDF OCR can stay silent until Gemini finishes ingestion. Keep the first-chunk
 * window wider than any normal model budget, but inside the route-level PDF read
 * deadline so a silent read that runs out of time still leaves room for the
 * extracted-text retry before the route ends the turn. */
export const PDF_FIRST_CHUNK_TIMEOUT_MS = AI_TIMEOUTS.chat.pdfFirstChunk;
/** A lane that has not produced a chunk within this window is shadowed by the next lane. */
export const LANE_HEDGE_AFTER_MS = AI_TIMEOUTS.chat.laneHedge;
/** At most two lanes run at once: the silent lane plus its hedge. */
export const MAX_PARALLEL_LANES = 2;

/** Lane failures that earn one whole-chain retry: timeouts and 429/5xx responses. */
export function isRetryableLaneFailure(error: unknown): boolean {
  const failure = describeProviderFailure(error);
  if (failure.kind === 'timeout') return true;
  return failure.kind === 'http' && (failure.status === 429 || (failure.status ?? 0) >= 500);
}

/**
 * PDF resilience fallback: drop the native PDF payloads, extract the document
 * text server-side, and return a request whose PDFs are ordinary extracted-text
 * attachments. The standard provider chain can then answer the turn, so a PDF
 * never hard-fails on a Gemini outage or timeout.
 */
export async function buildPdfTextFallbackRequest(
  request: ValidatedChatRequest,
): Promise<ValidatedChatRequest> {
  const attachments = await Promise.all(
    (request.attachments ?? []).map(async (item): Promise<PreparedAttachment> => {
      if (item.kind !== 'pdf' || !item.pdfBase64) return item;
      const textOnly: PreparedAttachment = { ...item };
      delete textOnly.pdfBase64;
      if (textOnly.content && textOnly.content.trim()) return textOnly;
      try {
        const extracted = await extractPdf(Buffer.from(item.pdfBase64, 'base64'));
        textOnly.content =
          extracted.content.trim() ||
          `[No selectable text was found in ${item.name}. It may be a scanned or image-only PDF.]`;
      } catch {
        textOnly.content = `[The text of ${item.name} could not be extracted.]`;
      }
      return textOnly;
    }),
  );
  return { ...request, attachments };
}

/** Provider order: latency-first for Light, quality-first for Kavora and Pro. */
export const SPEED_LANE_ORDER: Record<'fast' | 'balanced' | 'deep', Provider[]> = {
  // Native vendor keys lead: Groq is the low-latency lane for fast turns; the
  // quality-first tiers keep the historical vendor order.
  fast: ['groq', 'gemini', 'nvidia', 'openai', 'openrouter', 'anthropic'],
  balanced: ['nvidia', 'gemini', 'anthropic', 'openai', 'groq', 'openrouter'],
  deep: ['nvidia', 'gemini', 'anthropic', 'openai', 'groq', 'openrouter'],
};

/**
 * One provider lane for a turn. `degradedReasoning` marks a general-purpose
 * lane that answers without native reasoning, used only after every documented
 * reasoning lane for the turn has failed.
 */
export type ProviderLane = Connection & { degradedReasoning?: true };

/**
 * Ordered provider lanes for this turn. BYOK is always a single lane; otherwise
 * server keys are tried in speed-tier order so a slow or failing provider can be
 * skipped without the user waiting on it.
 *
 * Deep-reasoning turns originally stopped at the few models with a documented
 * reasoning contract, so one failed heavy lane ended the turn with
 * `provider_unavailable` even when a working Gemini/Groq key was configured.
 * The reasoning lanes therefore stay first (quality first), followed by the same
 * providers' general lanes (availability second).
 */
export function resolveProviderChain(
  request: ValidatedChatRequest,
  plan: SpeedPlan,
  allowServerProviders: boolean,
): ProviderLane[] {
  const needsVision = Boolean(
    request.attachments?.some((item) => item.kind === 'image' && item.imageDataUrl),
  );
  const needsNativePdf = Boolean(
    request.attachments?.some((item) => item.kind === 'pdf' && item.pdfBase64),
  );
  const registryModel = MODELS.find((item) => item.id === request.modelId);
  const pinnedModel = getPinnedModel(request);
  if (pinnedModel) {
    const connection = resolveProviderConnection(
      request.modelId,
      request.providerConfig,
      allowServerProviders,
      true,
    );
    if (!connection) return [];
    // Native PDF ingestion is Gemini-only. Other pinned models get one retry
    // with server-extracted text; they never move to Gemini or another model.
    if (needsNativePdf && connection.provider !== 'gemini') return [];
    if (needsVision && !supportsDocumentedVision(connection.provider, connection.model)) return [];
    if (
      request.extendedThinking &&
      !supportsDocumentedReasoning(connection.provider, connection.model)
    ) {
      return [];
    }
    // The pinned model never changes, but every configured key is a separate
    // lane: an exhausted key rotates to the next one for the same model.
    const byok = request.providerConfig?.apiKey?.trim();
    const keys = byok ? [byok] : providerApiKeys(providers[connection.provider].env);
    return (keys.length ? keys : [connection.apiKey]).map((apiKey) => ({
      provider: connection.provider,
      apiKey,
      model: connection.model,
    }));
  }
  if (registryModel && !request.providerConfig?.apiKey?.trim() && allowServerProviders) {
    const candidates = [
      registryModel,
      ...['gemini-3.8-flash', 'gpt-oss-120b']
        .filter((id) => id !== registryModel.id)
        .map((id) => MODELS.find((model) => model.id === id)!),
    ];
    const chain: ProviderLane[] = [];
    // Direct engine callers that name a catalog model without the server-derived
    // pin flag keep automatic failover across the configured vendor keys.
    for (const model of candidates) {
      const provider: Provider = model.provider === 'google' ? 'gemini' : model.provider;
      if (needsVision && !supportsDocumentedVision(provider, model.apiModelId)) continue;
      for (const apiKey of providerApiKeys(providers[provider].env)) {
        chain.push({ provider, apiKey, model: model.apiModelId });
      }
    }
    return chain;
  }
  if (needsNativePdf) {
    const config = request.providerConfig;
    const geminiByok = config?.provider === 'gemini' ? config.apiKey?.trim() : undefined;
    const serverGemini = allowServerProviders ? process.env.GEMINI_API_KEY?.trim() : undefined;
    const apiKey = geminiByok || serverGemini;
    if (!apiKey) return [];
    const model =
      config?.provider === 'gemini' && config.upstreamModel
        ? config.upstreamModel
        : request.extendedThinking
          ? (documentedReasoningModel('gemini') ?? modelAtProfile('gemini', request.modelId))
          : modelAtProfile('gemini', request.modelId);
    if (request.extendedThinking && !supportsDocumentedReasoning('gemini', model)) return [];
    return [{ provider: 'gemini', apiKey, model }];
  }
  const byok = request.providerConfig?.apiKey?.trim();
  if (byok) {
    const config = request.providerConfig!;
    if (request.extendedThinking) {
      const model = config.upstreamModel ?? documentedReasoningModel(config.provider);
      if (!model || !supportsDocumentedReasoning(config.provider, model)) return [];
      // A BYOK photo turn needs *both* documented reasoning and documented
      // image input; anything less fails closed instead of losing the photos.
      if (needsVision && !supportsDocumentedVision(config.provider, model)) return [];
      return [{ provider: config.provider, apiKey: byok, model }];
    }
    const connection = resolveProviderConnection(request.modelId, config, allowServerProviders);
    if (!connection) return [];
    // An unverifiable BYOK model is never handed pixels: fail clearly instead of
    // sending a text-only request the user would read as a photo analysis.
    if (needsVision && !supportsDocumentedVision(connection.provider, connection.model)) return [];
    return [connection];
  }

  if (!allowServerProviders) return [];

  // Web-search synthesis has no failover lane of its own, so it must start on
  // the deep ordering (best-known models first). The cheap fast-tier models are
  // not callable with every provider key (restricted Groq keys reject
  // `llama-3.1-8b-instant`), which used to fail every grounded answer.
  const tier = request.webSearch ? 'deep' : plan.tier;
  let order = [...SPEED_LANE_ORDER[tier]];
  // A configured primary (KAVORA_PRIMARY_PROVIDER, when set) is moved to the
  // front of the quality tiers. The fast tier keeps its latency-first order,
  // where a slow vendor lane must not sit in front of the quick ones.
  if (tier !== 'fast') {
    const configuredPrimary = preferredServerProvider();
    if (configuredPrimary) {
      order = [configuredPrimary, ...order.filter((provider) => provider !== configuredPrimary)];
    }
  }

  const chain: ProviderLane[] = [];
  const degraded: ProviderLane[] = [];
  for (const provider of order) {
    // Each configured key is its own lane. A single-key deployment behaves
    // exactly as before; a key pool survives one exhausted free tier.
    const keys = providerApiKeys(providers[provider].env);
    if (!keys.length) continue;
    if (request.extendedThinking) {
      const model = documentedReasoningModel(provider);
      // A photo turn only keeps lanes whose complete image set can be sent.
      const reasoningModel =
        model && (!needsVision || supportsDocumentedVision(provider, model)) ? model : undefined;
      // Every keyed provider also offers a general lane, so a rejected or broken
      // reasoning request degrades instead of failing the turn outright.
      const fallbackModel = degradedReasoningModel(provider, request.modelId, reasoningModel);
      const generalModel =
        fallbackModel && (!needsVision || supportsDocumentedVision(provider, fallbackModel))
          ? fallbackModel
          : undefined;
      for (const apiKey of keys) {
        if (reasoningModel) chain.push({ provider, apiKey, model: reasoningModel });
        if (generalModel) {
          degraded.push({ provider, apiKey, model: generalModel, degradedReasoning: true });
        }
      }
      continue;
    }
    const model =
      tier === 'fast'
        ? provider === 'nvidia'
          ? modelAt(provider, 0)
          : modelAt(provider, 2)
        : modelAtProfile(provider, request.modelId);
    // Never route a photo turn to a text-only model, even as a failover lane.
    if (needsVision && !supportsDocumentedVision(provider, model)) {
      const visionModel = documentedVisionModel(provider);
      if (!visionModel) continue;
      for (const apiKey of keys) chain.push({ provider, apiKey, model: visionModel });
      continue;
    }
    for (const apiKey of keys) chain.push({ provider, apiKey, model });
  }
  return [...chain, ...degraded];
}

/**
 * True when the built-in, keyless default live provider should be attempted
 * for this turn. It runs automatically outside the unit-test runtime, and a
 * test must opt in through the `x-kavora-default-live: true` header.
 */
export function isDefaultLiveEnabled(headers?: Headers): boolean {
  return isBuiltInLiveEnabled(headers ?? new Headers());
}

/**
 * Engine mode advertised by `/api/health` and the workspace badge.
 * `live` means a real model will answer: a BYOK/server key or the built-in
 * keyless default lane.
 */
export function getEngineMode(): EngineMode {
  return resolveProviderConnection('kavora') || isDefaultLiveEnabled() ? 'live' : 'synthesizer';
}

/**
 * Build the system prompt. Only trusted, server-computed observations belong here.
 * Retrieved web evidence is attached to the user turn instead (see prepareLiveRequest).
 *
 * On turns that genuinely need a professional long-form answer (explicit
 * depth requests, multi-part questions, Think mode, or the Detailed response
 * style), the deep-answer writing contract is appended. Everyday turns keep
 * the concise prompt so short questions stay short.
 */
/**
 * Exported as a testing seam: the depth-aware prompt composition can be
 * verified without driving a full provider stream.
 */
