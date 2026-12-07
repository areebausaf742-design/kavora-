import { registerFirstPartyAdapters } from './first-party';

/** Explicit server bootstrap: importing this module registers all built-ins. */
export function bootstrapPluginAdapters(): void {
  registerFirstPartyAdapters();
}

bootstrapPluginAdapters();
