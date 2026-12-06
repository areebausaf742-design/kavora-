/**
 * Adapter registration.
 *
 * Agent 2's adapters register themselves here at server start-up. The runtime
 * never discovers adapters by module path scanning (that would make the effective
 * capability set depend on bundling order); registration is explicit.
 *
 * Registration is idempotent per provider id, so a hot-reload cannot duplicate an
 * adapter, and a duplicate registration with different configuration is rejected
 * loudly rather than silently replacing the first one.
 */
import type { PluginProviderAdapter, ProviderId } from '@/server/plugins/contracts';

const adapters = new Map<ProviderId, PluginProviderAdapter>();

export function registerAdapter(adapter: PluginProviderAdapter): void {
  if (!adapter || typeof adapter.providerId !== 'string') {
    throw new TypeError('Adapter must declare a providerId');
  }
  const existing = adapters.get(adapter.providerId);
  if (existing && existing !== adapter) {
    throw new Error(`Adapter already registered for provider "${adapter.providerId}"`);
  }
  adapters.set(adapter.providerId, adapter);
}

export function registerAdapters(list: readonly PluginProviderAdapter[]): void {
  for (const adapter of list) registerAdapter(adapter);
}

export function getAdapter(providerId: ProviderId): PluginProviderAdapter | undefined {
  return adapters.get(providerId);
}

export function listAdapters(): PluginProviderAdapter[] {
  return [...adapters.values()];
}

/** Test hook: clear registrations between cases. */
export function resetAdapterRegistry(): void {
  adapters.clear();
}
