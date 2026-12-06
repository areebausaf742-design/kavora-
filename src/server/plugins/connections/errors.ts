import type {
  PluginConnectionErrorCode,
  PluginProviderId,
  PluginValidationDetail,
} from './types';

export interface PluginConnectionErrorOptions {
  status: number;
  provider?: PluginProviderId;
  requiresReauth?: boolean;
  details?: PluginValidationDetail[];
  /** Internal validated returnTo path for browser redirect callbacks. */
  returnTo?: string;
}

/**
 * Credential-free, UI-safe error thrown across plugin connection adapters,
 * crypto helpers, persistence store, and service methods.
 *
 * Security invariant: Callers must pass only static, sanitized messages —
 * NEVER interpolate raw tokens, encryption keys, client secrets, or upstream
 * provider response bodies into `message`.
 */
export class PluginConnectionError extends Error {
  readonly code: PluginConnectionErrorCode;
  readonly status: number;
  readonly provider?: PluginProviderId;
  readonly requiresReauth?: boolean;
  readonly details?: PluginValidationDetail[];
  readonly returnTo?: string;

  constructor(
    code: PluginConnectionErrorCode,
    message: string,
    options: PluginConnectionErrorOptions,
  ) {
    super(message);
    this.name = 'PluginConnectionError';
    this.code = code;
    this.status = options.status;
    this.provider = options.provider;
    this.requiresReauth = options.requiresReauth;
    this.details = options.details;
    this.returnTo = options.returnTo;
  }

  toJSON(): {
    code: PluginConnectionErrorCode;
    message: string;
    provider?: PluginProviderId;
    requiresReauth?: boolean;
    details?: PluginValidationDetail[];
  } {
    return {
      code: this.code,
      message: this.message,
      ...(this.provider ? { provider: this.provider } : {}),
      ...(this.requiresReauth !== undefined ? { requiresReauth: this.requiresReauth } : {}),
      ...(this.details && this.details.length > 0 ? { details: this.details } : {}),
    };
  }
}

export function toPluginErrorResponse(
  action: string,
  error: unknown,
  extraHeaders?: HeadersInit,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Content-Type-Options', 'nosniff');

  if (error instanceof PluginConnectionError) {
    return Response.json(
      {
        ok: false,
        action,
        error: error.toJSON(),
      },
      { status: error.status, headers },
    );
  }

  return Response.json(
    {
      ok: false,
      action,
      error: {
        code: 'INTERNAL_ERROR' satisfies PluginConnectionErrorCode,
        message: 'Plugin connection operation failed.',
      },
    },
    { status: 500, headers },
  );
}

export function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  if (signal?.aborted) return true;
  if (!(error instanceof Error)) return false;
  return error.name === 'AbortError' || error.name === 'TimeoutError';
}
