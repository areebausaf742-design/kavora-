import {
  isProvider,
  providers,
  type Provider,
} from '@/lib/ai/provider-client';
import { initialThreads } from '@/lib/mock-threads';
import { DEFAULT_SETTINGS, parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';
import type { WorkspaceSnapshot } from '@/types/workspace';

export const PROVIDER_STORAGE_KEY = 'kavora.providers.v1';
const SESSION_KEYS_STORAGE_KEY = 'kavora.provider-session-keys.v1';
export const WORKSPACE_SYNC_EVENT = 'kavora:workspace-sync';
/** Label for the keyless lane that answers before any configuration exists. */
export const BUILT_IN_LIVE_LABEL = 'Kavora Default Live';
export const BUILT_IN_LIVE_DESCRIPTION =
  'A built-in keyless cloud model streams real replies by default. Add a key to override it.';
/**
 * Display name for the built-in lane's model. The concrete model id is chosen
 * server-side from the live provider catalogue, so the browser only ever shows
 * this label — never a hardcoded upstream model identifier.
 */
export const BUILT_IN_LIVE_MODEL_LABEL = 'Server-selected text model';
export const tiers = { kavora: 'Kavora', pro: 'Kavora Pro', light: 'Kavora Light' } as const;
export type Tier = keyof typeof tiers;
export const tierIds = Object.keys(tiers) as Tier[];
export const providerIds = Object.keys(providers) as Provider[];
export type ProviderState = {
  activeProvider: Provider | null;
  cleanMode: boolean;
  keys: Partial<Record<Provider, string>>;
  rememberKeys?: Partial<Record<Provider, boolean>>;
  models: Partial<Record<Provider, Partial<Record<Tier, string>>>>;
};
export const defaultState: ProviderState = {
  activeProvider: null,
  cleanMode: false,
  keys: {},
  models: {},
};

export function toProviderTier(modelId: string): Tier {
  if (modelId === 'pro' || modelId === 'kavora-pro') return 'pro';
  if (modelId === 'light' || modelId === 'kavora-light') return 'light';
  return 'kavora';
}

type ProviderKeys = ProviderState['keys'];
const memoryKeys = new WeakMap<Storage, ProviderKeys>();

function readSessionKeys(storage: Storage): ProviderKeys {
  const inMemory = memoryKeys.get(storage);
  if (inMemory) return inMemory;
  try {
    return JSON.parse(window.sessionStorage.getItem(SESSION_KEYS_STORAGE_KEY) ?? 'null') ?? {};
  } catch {
    return {};
  }
}

function saveSessionKeys(storage: Storage, keys: ProviderKeys) {
  try {
    if (Object.keys(keys).length > 0) {
      window.sessionStorage.setItem(SESSION_KEYS_STORAGE_KEY, JSON.stringify(keys));
    } else {
      window.sessionStorage.removeItem(SESSION_KEYS_STORAGE_KEY);
    }
    memoryKeys.delete(storage);
  } catch {
    memoryKeys.set(storage, keys);
  }
}

export function readProviderState(storage: Storage): ProviderState {
  const raw = storage.getItem(PROVIDER_STORAGE_KEY);
  if (!raw) return defaultState;
  let saved: (Partial<ProviderState> & { cleanWorkspaceMode?: unknown }) | null;
  try {
    saved = JSON.parse(raw);
  } catch {
    return defaultState;
  }
  const state: ProviderState = {
    ...defaultState,
    keys: {},
    models: {},
    cleanMode: saved?.cleanMode === true || saved?.cleanWorkspaceMode === true,
    activeProvider: isProvider(saved?.activeProvider) ? saved.activeProvider : null,
  };
  const sessionKeys = readSessionKeys(storage);
  let needsMigration = false;
  for (const provider of providerIds) {
    const remembered = saved?.rememberKeys?.[provider] === true;
    if (remembered) (state.rememberKeys ??= {})[provider] = true;
    const localKey = saved?.keys?.[provider];
    if (!remembered && typeof localKey === 'string') needsMigration = true;
    const key = remembered ? localKey : (sessionKeys[provider] ?? localKey);
    if (typeof key === 'string' && key) state.keys[provider] = key.slice(0, 512);
    for (const tier of tierIds) {
      const model = saved?.models?.[provider]?.[tier];
      if (model !== undefined) {
        if (!providers[provider].models.some((candidate) => candidate === model)) {
          throw new Error(`Saved ${provider} model for ${tier} is no longer supported.`);
        }
        (state.models[provider] ??= {})[tier] = model;
      }
    }
  }
  if (needsMigration) saveProviderState(storage, state);
  return state;
}

export function saveProviderState(storage: Storage, state: ProviderState) {
  // Only persist identifiers advertised by the selected provider. This guards
  // both callers other than ProviderHub and stale/tampered browser state.
  for (const provider of providerIds) {
    for (const tier of tierIds) {
      const model = state.models[provider]?.[tier];
      if (model !== undefined && !providers[provider].models.includes(model as never)) {
        throw new Error(`Unsupported ${provider} model selection for ${tier}.`);
      }
    }
  }
  const rememberedKeys: ProviderKeys = {};
  const sessionKeys: ProviderKeys = {};
  for (const provider of providerIds) {
    const key = state.keys[provider];
    if (!key) continue;
    const target = state.rememberKeys?.[provider] === true ? rememberedKeys : sessionKeys;
    target[provider] = key;
  }
  storage.setItem(PROVIDER_STORAGE_KEY, JSON.stringify({ ...state, keys: rememberedKeys }));
  saveSessionKeys(storage, sessionKeys);
}

export function modelFor(state: ProviderState, provider: Provider, tier: Tier) {
  return state.models[provider]?.[tier] ?? providers[provider].models[tierIds.indexOf(tier)];
}

export function activeProviderConfig(
  state: ProviderState,
  tier: Tier,
): { provider: Provider; upstreamModel: string; apiKey?: string } | undefined {
  const provider = state.activeProvider;
  if (!provider) return undefined;
  const upstreamModel = modelFor(state, provider, tier);
  const apiKey = state.keys[provider]?.trim() || undefined;
  return {
    provider,
    upstreamModel,
    ...(apiKey ? { apiKey } : {}),
  };
}

export function activeProviderHeaders(state: ProviderState, tier: Tier): Headers {
  const headers = new Headers();
  const provider = state.activeProvider;
  if (provider) {
    headers.set('x-kavora-provider', provider);
    headers.set('x-kavora-model', modelFor(state, provider, tier));
    const key = state.keys[provider]?.trim();
    if (key) headers.set('x-kavora-api-key', key);
  }
  return headers;
}

/**
 * True when no provider has been configured yet, so Kavora's built-in keyless
 * live model is the one answering. Custom keys keep priority over it.
 */
export function isCleanWorkspaceMode(state: ProviderState): boolean {
  return state.activeProvider === null;
}

/**
 * The one-line status shown for the lane that will answer the next turn:
 * "Kavora Default Live" until a BYOK/server provider is active.
 */
export function activeProviderLabel(state: ProviderState): string {
  if (!state.activeProvider) return BUILT_IN_LIVE_LABEL;
  const name = providers[state.activeProvider].name;
  return state.keys[state.activeProvider]?.trim() ? name : `${name} (server key)`;
}

/** Describe the effective engine: configured provider first, built-in live second. */
export function providerModeSummary(state: ProviderState): {
  active: 'configured' | 'built-in-live';
  label: string;
  model: string;
  description: string;
} {
  const provider = state.activeProvider;
  if (provider) {
    return {
      active: 'configured',
      label: activeProviderLabel(state),
      model: modelFor(state, provider, 'kavora'),
      description: 'Your configured provider and key take priority over the built-in model.',
    };
  }
  return {
    active: 'built-in-live',
    label: BUILT_IN_LIVE_LABEL,
    model: BUILT_IN_LIVE_MODEL_LABEL,
    description: BUILT_IN_LIVE_DESCRIPTION,
  };
}

export function setCleanMode(
  storage: Storage,
  state: ProviderState,
  enabled: boolean,
): ProviderState {
  if (enabled) {
    const raw = storage.getItem(STORAGE_KEY);
    const emptyWorkspace: WorkspaceSnapshot = {
      version: 1,
      threads: [],
      conversations: {},
      activeId: null,
      modelId: 'pro',
      settings: { ...DEFAULT_SETTINGS },
    };
    const workspace: WorkspaceSnapshot | null = raw === null ? emptyWorkspace : parseWorkspace(raw);
    if (!workspace) throw new Error('Workspace data could not be read; nothing was removed.');
    const demoIds = new Set(initialThreads.map((thread) => thread.id));
    const threads = workspace.threads.filter((thread) => !demoIds.has(thread.id));
    const conversations = Object.fromEntries(
      threads.map(({ id }) => [id, workspace.conversations[id] ?? []]),
    );
    const activeId = threads.some(({ id }) => id === workspace.activeId)
      ? workspace.activeId
      : (threads[0]?.id ?? null);
    storage.setItem(
      STORAGE_KEY,
      JSON.stringify({ ...workspace, threads, conversations, activeId }),
    );
  }
  const next = { ...state, cleanMode: enabled };
  saveProviderState(storage, next);
  return next;
}
