import {
  PLUGIN_PROVIDER_IDS,
  type EnvSource,
  type PluginOAuthProvider,
  type PluginProviderDescriptor,
  type PluginProviderId,
} from '../connections/types';
import { figmaProvider } from './figma';
import { githubProvider } from './github';
import { linearProvider } from './linear';
import { supabaseProvider } from './supabase';
import { vercelProvider } from './vercel';

const PROVIDER_REGISTRY: Readonly<Record<PluginProviderId, PluginOAuthProvider>> = Object.freeze({
  github: githubProvider,
  supabase: supabaseProvider,
  vercel: vercelProvider,
  linear: linearProvider,
  figma: figmaProvider,
});

export function isPluginProviderId(value: unknown): value is PluginProviderId {
  return typeof value === 'string' && Object.hasOwn(PROVIDER_REGISTRY, value);
}

export function getPluginProvider(id: PluginProviderId): PluginOAuthProvider {
  return PROVIDER_REGISTRY[id];
}

/** True only when the provider has a complete, end-to-end connection flow. */
export function isPluginProviderImplemented(id: PluginProviderId): boolean {
  return PROVIDER_REGISTRY[id].describe(process.env).implemented;
}

export function isPluginProviderConfigured(
  id: PluginProviderId,
  env: EnvSource = process.env,
): boolean {
  return PROVIDER_REGISTRY[id].isConfigured(env);
}

export function listPluginProviderDescriptors(
  env: EnvSource = process.env,
  filterProvider?: PluginProviderId,
): PluginProviderDescriptor[] {
  const ids = filterProvider ? [filterProvider] : PLUGIN_PROVIDER_IDS;
  return ids.map((id) => PROVIDER_REGISTRY[id].describe(env));
}
