import { registerFirstPartyAdapters } from './first-party';

/** Explicit server bootstrap: registers all built-ins when called by the runtime initializer. */
export function bootstrapPluginAdapters(): void {
  registerFirstPartyAdapters();
}
