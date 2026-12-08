import { randomUUID } from 'node:crypto';
import { isServerProvidersEnabled } from '@/lib/ai/rate-limit';
import {
  hasBearerAuthorization,
  requireVerifiedPluginUser,
} from '@/server/plugins/connections/auth';
import { PluginConnectionError } from '@/server/plugins/connections/errors';
import {
  analyzeIntent,
  createPluginRuntime,
  toModelTools,
  type ModelTool,
} from '@/server/plugins/runtime';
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

/** Longest model-supplied argument string accepted for one tool call. */
export const MAX_TOOL_ARGUMENT_CHARS = 16_000;

/** One read-only plugin tool the chat model may call this turn. */
export type ChatPluginTool = ModelTool;

export interface ChatPluginContext {
  /** True only after `requireVerifiedPluginUser` accepted the bearer token. */
  authenticated: boolean;
  /** Connections the verified owner has, in any state. */
  connectionCount: number;
  /** Connections in a usable state whose tools were discovered. */
  usableConnectionCount: number;
  /** Tools discovered across those connections, before the read-only filter. */
  discoveredToolCount: number;
  /** Verified, bounded findings from the deterministic pre-execution pass. */
  promptBlock: string | null;
  /** Tools to send to the model. Empty on a plugin-irrelevant turn. */
  tools: ChatPluginTool[];
}

export interface ChatPluginToolCall {
  /** Model-visible function name from {@link ChatPluginTool.name}. */
  name: string;
  /** Raw JSON arguments string as the provider streamed it. */
  arguments: string;
}

export interface ChatPluginToolResult {
  ok: boolean;
  /** Untrusted provider data (already verified/bounded) or a safe sentence. */
  content: string;
  /** Fixed contract code when `ok` is false. */
  code?: string;
}

function failure(code: string, content: string): ChatPluginToolResult {
  return { ok: false, code, content };
}

function errorCodes(errors: readonly { code: string }[] | undefined): string[] {
  return [...new Set((errors ?? []).map((entry) => entry.code))].slice(0, 5);
}

/**
 * Resolve read-only plugin findings and the callable tool set for one
 * authenticated chat turn. Plugins are deliberately optional for ordinary/guest
 * chat: connection auth, persistence, encryption or upstream failures never make
 * the main chat route fail.
 */
export async function runChatPluginContext(
  request: Request,
  userMessage: string,
  signal?: AbortSignal,
): Promise<ChatPluginContext | null> {
  if (!isServerProvidersEnabled() || !hasBearerAuthorization(request)) {
    console.info('[plugins] chat context skipped', {
      authenticated: false,
      reason: isServerProvidersEnabled() ? 'no-bearer' : 'providers-disabled',
    });
    return null;
  }
  let authenticated = false;
  try {
    const user = await requireVerifiedPluginUser(request);
    authenticated = true;
    const { result, discovery } = await getRuntime().orchestrate({
      owner: { ownerId: user.id, requestId: randomUUID() },
      userMessage: userMessage.slice(0, 8_000),
      signal,
    });
    const codes = errorCodes(result.errors);
    if (codes.length > 0) {
      // Structured error codes are fixed contract values; never log raw upstream
      // errors, user input, owner ids, access tokens, or provider response bodies.
      console.warn('[plugins] chat runtime reported provider errors', { codes });
    }
    const views = discovery?.views ?? [];
    const intent = analyzeIntent(userMessage.slice(0, 8_000));
    // An ordinary chat turn must stay inert: no tools array, no behaviour change.
    const relevant = intent.capabilities.length > 0 || intent.providerHints.length > 0;
    const tools = toModelTools(views, { isPluginRelevant: relevant });
    const discoveredToolCount = views.reduce((total, view) => total + view.tools.length, 0);
    // Credential-free trace: counts and fixed codes only.
    console.info('[plugins] chat context', {
      authenticated,
      connections: discovery?.connectionCount ?? 0,
      usableConnections: views.length,
      discoveredTools: discoveredToolCount,
      tools: tools.length,
      promptBlock: Boolean(result.promptBlock),
    });
    return {
      authenticated,
      connectionCount: discovery?.connectionCount ?? 0,
      usableConnectionCount: views.length,
      discoveredToolCount,
      promptBlock: result.promptBlock ?? null,
      tools,
    };
  } catch (error) {
    // Keep provider, auth, persistence and credential details out of chat logs
    // while retaining a fixed, credential-free diagnostic for operations.
    console.warn('[plugins] chat context unavailable', {
      authenticated,
      code: safeFailureCode(error),
    });
    return null;
  }
}

/**
 * Execute one model-requested plugin tool call.
 *
 * The caller is re-verified, the function name is resolved from *fresh*
 * discovery for that owner (never from the request), and the resulting proposal
 * goes through `runtime.invoke`, which re-validates ownership, tool existence,
 * arguments, scopes and approval policy before anything runs. The result is
 * untrusted data for the model, or a safe sentence it can relay.
 */
export async function runChatPluginToolCall(
  request: Request,
  call: ChatPluginToolCall,
  signal?: AbortSignal,
): Promise<ChatPluginToolResult> {
  if (!isServerProvidersEnabled() || !hasBearerAuthorization(request)) {
    return failure('UNAUTHENTICATED', 'Connected plugin tools are unavailable for this turn.');
  }
  let authenticated = false;
  try {
    const user = await requireVerifiedPluginUser(request);
    authenticated = true;
    const name = typeof call?.name === 'string' ? call.name : '';
    const rawArguments = typeof call?.arguments === 'string' ? call.arguments : '';
    if (!name || rawArguments.length > MAX_TOOL_ARGUMENT_CHARS) {
      return failure('INVALID_TOOL_ARGUMENTS', 'The model supplied invalid arguments for that plugin tool.');
    }
    let args: unknown;
    try {
      args = rawArguments.trim() ? JSON.parse(rawArguments) : {};
    } catch {
      return failure('INVALID_TOOL_ARGUMENTS', 'The model supplied invalid arguments for that plugin tool.');
    }
    if (typeof args !== 'object' || args === null || Array.isArray(args)) {
      return failure('INVALID_TOOL_ARGUMENTS', 'The model supplied invalid arguments for that plugin tool.');
    }

    const pluginRuntime = getRuntime();
    const discovery = await pluginRuntime.discover({ ownerId: user.id, signal });
    const tool = toModelTools(discovery.views).find((candidate) => candidate.name === name);
    if (!tool) {
      return failure('UNKNOWN_TOOL', 'That connected plugin tool is not available for this account.');
    }

    const { result } = await pluginRuntime.invoke({
      owner: { ownerId: user.id, requestId: randomUUID() },
      proposal: {
        providerId: tool.providerId,
        connectionId: tool.connectionId,
        toolName: tool.toolName,
        args: args as Record<string, unknown>,
      },
      signal,
    });
    const codes = errorCodes(result.errors);
    console.info('[plugins] chat tool call', {
      authenticated: true,
      tool: `${tool.providerId}.${tool.toolName}`,
      state: result.state,
      findings: result.findings.length,
      evidence: result.evidence.length,
      ...(codes.length > 0 ? { codes } : {}),
    });

    if (result.state === 'awaiting-approval' || result.pendingApprovals.length > 0) {
      return failure('APPROVAL_REQUIRED', 'That plugin tool needs your approval before it can run.');
    }
    if (result.state === 'cancelled') {
      return failure('CANCELLED', 'The connected plugin tool call was cancelled.');
    }
    if (result.state === 'failed' || result.state === 'partially-completed') {
      const code = codes[0] ?? 'TOOL_EXECUTION_FAILED';
      return failure(code, `The connected plugin tool could not complete this request (${code}).`);
    }
    return {
      ok: true,
      content: result.promptBlock ?? 'The plugin tool ran but returned no usable data.',
    };
  } catch (error) {
    const code = safeFailureCode(error);
    console.warn('[plugins] chat tool call unavailable', { authenticated, code });
    return failure(code, 'Connected plugin tools are unavailable for this turn.');
  }
}
