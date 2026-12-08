/**
 * Public server-only entry point for Kavora's secure per-user plugin connections.
 * Consumed by `/api/tools/route.ts` and Agent 3's plugin orchestration runtime.
 */

export * from './types';
export { PluginConnectionError, toPluginErrorResponse } from './errors';
export {
  assertVerifiedUserUuid,
  getOptionalVerifiedPluginUser,
  isVerifiedAuthConfigured,
  requireVerifiedPluginUser,
  type VerifiedPluginUser,
} from './auth';
export {
  buildClearOAuthBindingSetCookie,
  buildOAuthBindingSetCookie,
  buildPkceAad,
  buildTokenAad,
  decryptSecret,
  encryptSecret,
  FORBIDDEN_PUBLIC_ENCRYPTION_KEY_ENV,
  generateBrowserBindingToken,
  generateOAuthState,
  generatePkcePair,
  hashOpaqueToken,
  isPluginEncryptionConfigured,
  OAUTH_BINDING_COOKIE_NAME,
  OAUTH_STATE_TTL_SECONDS,
  parseOAuthBindingCookie,
  PLUGIN_ENCRYPTION_KEY_ENV,
  PLUGIN_ENCRYPTION_KEY_PREVIOUS_ENV,
  safeEqualString,
  validatePluginEncryptionConfig,
  type EncryptionConfigCheck,
} from './crypto';
export {
  buildCallbackRedirectLocation,
  CALLBACK_ACTION,
  CANONICAL_TOOLS_PATH,
  getProviderRedirectEnvKey,
  OAUTH_BASE_URL_ENV,
  reconstructCallbackUriCandidates,
  resolveExpectedRedirectUri,
  validateClientRedirectUri,
  validateReturnToPath,
  verifyCallbackMatchesStoredRedirectUri,
} from './redirect';
export { isPluginPersistenceConfigured, PostgrestPluginConnectionStore } from './store';
export {
  computeReconnectionInfo,
  createPluginConnectionService,
  getPluginConnectionService,
  pluginConnectionsReadLimiter,
  pluginConnectionsWriteLimiter,
  resetPluginConnectionGuards,
  toPublicConnection,
  type ConnectWithAccessTokenResult,
  type DisconnectConnectionResult,
  type HandleCallbackResult,
  type ListConnectionsResult,
  type PluginConnectionService,
  type PluginConnectionServiceDeps,
  type RefreshConnectionResult,
  type StartConnectionResult,
  type StatusConnectionResult,
} from './service';
export {
  getPluginProvider,
  isPluginProviderConfigured,
  isPluginProviderId,
  isPluginProviderImplemented,
  listPluginProviderDescriptors,
} from '../providers/registry';
