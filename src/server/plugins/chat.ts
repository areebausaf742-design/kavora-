import { randomUUID } from 'node:crypto';
import { isServerProvidersEnabled } from '@/lib/ai/rate-limit';
import { requireVerifiedPluginUser } from '@/server/plugins/connections/auth';
import { createPluginRuntime } from '@/server/plugins/runtime';
import { bootstrapPluginAdapters } from '@/server/plugins/adapters/bootstrap';
import { listAdapters } from '@/server/plugins/registry/adapters';

let runtime: ReturnType<typeof createPluginRuntime> | undefined;

function getRuntime(): ReturnType<typeof createPluginRuntime> {
  bootstrapPluginAdapters();
  runtime ??= createPluginRuntime({ adapters: listAdapters() });
  return runtime;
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
    return result.promptBlock ?? null;
  } catch {
    // Keep provider, auth, persistence and credential errors out of chat logs and
    // user-visible model context. The existing chat response remains available.
    return null;
  }
}
