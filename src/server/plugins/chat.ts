import { randomUUID } from 'node:crypto';
import { isServerProvidersEnabled } from '@/lib/ai/rate-limit';
import { requireVerifiedPluginUser } from '@/server/plugins/connections/auth';
import { PluginConnectionError } from '@/server/plugins/connections/errors';
import { createPluginRuntime } from '@/server/plugins/runtime';
import { bootstrapPluginAdapters } from '@/server/plugins/adapters/bootstrap';
import { listAdapters } from '@/server/plugins/registry/adapters';

let runtime: ReturnType<typeof createPluginRuntime> | undefined;

function getRuntime(): ReturnType<typeof createPluginRuntime> {
  if (!runtime) {
    bootstrapPluginAdapters();
    runtime = createPluginRuntime({ adapters: listAdapters() });
  }
  return runtime;
}

function safeFailureCode(error: unknown): string {
  if (error instanceof PluginConnectionError) return error.code;
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) {
    return 'REQUEST_ABORTED';
  }
  return 'INTERNAL_ERROR';
}

/**
 * Resolve read-only plugin findings for one authenticated chat turn. Plugins are
 * deliberately optional for ordinary/guest chat: connection auth, persistence,
 * encryption or upstream failures never make the main chat route fail.
 */
export async function runChatPluginContext(
  request: Request,
  userMessage: string,
  signal?: AbortSignal,
): Promise<string | null> {
  if (!isServerProvidersEnabled() || !request.headers.get('authorization')?.startsWith('Bearer ')) {
    return null;
  }
  try {
    const user = await requireVerifiedPluginUser(request);
    const { result } = await getRuntime().orchestrate({
      owner: { ownerId: user.id, requestId: randomUUID() },
      userMessage: userMessage.slice(0, 8_000),
      signal,
    });
    const errorCodes = [...new Set(result.errors.map((entry) => entry.code))].slice(0, 5);
    if (errorCodes.length > 0) {
      // Structured error codes are fixed contract values; never log raw upstream
      // errors, user input, owner ids, access tokens, or provider response bodies.
      console.warn('[plugins] chat runtime reported provider errors', { codes: errorCodes });
    }
    return result.promptBlock ?? null;
  } catch (error) {
    // Keep provider, auth, persistence and credential details out of chat logs
    // while retaining a fixed, credential-free diagnostic for operations.
    console.warn('[plugins] chat context unavailable', { code: safeFailureCode(error) });
    return null;
  }
}
