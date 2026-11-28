import { isProvider, providers, type Provider } from '@/lib/ai/provider-client';
import { initialThreads } from '@/lib/mock-threads';
import { DEFAULT_SETTINGS, parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';
import type { WorkspaceSnapshot } from '@/types/workspace';

export const PROVIDER_STORAGE_KEY = 'kavora.providers.v1';
export const WORKSPACE_SYNC_EVENT = 'kavora:workspace-sync';
export const tiers = { kavora: 'Kavora', pro: 'Kavora Pro', light: 'Kavora Light' } as const;
export type Tier = keyof typeof tiers;
export const tierIds = Object.keys(tiers) as Tier[];
export const providerIds = Object.keys(providers) as Provider[];
export type ProviderState = {
  activeProvider: Provider | null;
  cleanMode: boolean;
  keys: Partial<Record<Provider, string>>;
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
  for (const provider of providerIds) {
    const key = saved?.keys?.[provider];
    if (typeof key === 'string') state.keys[provider] = key.slice(0, 512);
    for (const tier of tierIds) {
      const model = saved?.models?.[provider]?.[tier];
      if (providers[provider].models.some((candidate) => candidate === model)) {
        (state.models[provider] ??= {})[tier] = model;
      }
    }
  }
  return state;
}

export function saveProviderState(storage: Storage, state: ProviderState) {
  storage.setItem(PROVIDER_STORAGE_KEY, JSON.stringify(state));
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
