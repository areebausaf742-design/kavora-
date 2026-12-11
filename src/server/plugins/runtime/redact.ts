/**
 * Secret scrubbing for server-side logs and model-facing error text.
 *
 * The runtime never *writes* tokens, but error objects it receives from
 * adapters, credential resolvers or upstream SDKs may embed them (a 401 body
 * echoing the bearer token, an encryption key in a configuration error, a
 * `?token=` query parameter on a failed request URL). Anything that reaches
 * `console.*`, a trace event, or the model-facing prompt block must pass
 * through here first.
 *
 * Two layers:
 *  - value patterns catch secret *shapes* (GitHub PATs, JWTs / Supabase keys,
 *    `v1:` AES-GCM envelopes, 64-hex encryption keys, bearer headers, token
 *    query parameters) wherever they appear in free text;
 *  - key names catch structured fields (`access_token`, `refresh_token`,
 *    `KAVORA_PLUGIN_ENCRYPTION_KEY`, …) in log field objects.
 *
 * Scrubbing is deliberately aggressive: a mangled diagnostic is acceptable, a
 * leaked credential is not.
 */
import { PLUGIN_ERROR_CODES, type StructuredPluginError } from '@/server/plugins/contracts';

export const REDACTED = '[REDACTED]';

/** Structured field names whose *values* must never be printed. */
const SENSITIVE_KEY_RE =
  /(?:^|[^a-z])(?:access[_-]?token|refresh[_-]?token|id[_-]?token|token|api[_-]?key|apikey|secret|password|passwd|authorization|auth[_-]?header|credential|cookies?|set[_-]?cookie|private[_-]?key|encryption[_-]?key|encryption[_-]?key[_-]?previous|bearer|session[_-]?id)(?:[^a-z]|$)/i;

/** Free-text shapes that indicate a live credential. */
const SECRET_VALUE_PATTERNS: readonly { pattern: RegExp; replacement: string }[] = [
  // GitHub fine-grained and classic PATs (ghp_, gho_, ghu_, ghs_, ghr_, github_pat_).
  { pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, replacement: REDACTED },
  { pattern: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, replacement: REDACTED },
  // JWTs — also the shape of Supabase service-role and anon keys.
  {
    pattern: /\beyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\b/g,
    replacement: REDACTED,
  },
  // `Authorization: Bearer <...>` / bare bearer credentials.
  { pattern: /\b(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, replacement: `$1${REDACTED}` },
  // The real five-part envelope includes an eight-hex key id before the IV.
  {
    pattern: /\bv1:[0-9a-f]{8}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]*/gi,
    replacement: REDACTED,
  },
  // Encrypted token envelopes produced by KAVORA_PLUGIN_ENCRYPTION_KEY (`v1:...`).
  { pattern: /\bv1:[A-Za-z0-9+/=_-]{16,}\b/g, replacement: REDACTED },
  // 64-hex secrets: the plugin encryption key (.env.example) and similar.
  { pattern: /\b[0-9a-f]{64,}\b/gi, replacement: REDACTED },
  // Common API-key prefixes (sk-, rk-, xoxb- style).
  { pattern: /\b(?:sk|rk|xoxb|xoxp)-[A-Za-z0-9_-]{16,}\b/g, replacement: REDACTED },
  // Secrets smuggled in query strings: ?token=…&api_key=…
  {
    pattern:
      /([?&](?:token|access_token|refresh_token|api_key|apikey|key|secret|password)=)[^&\s"']+/gi,
    replacement: `$1${REDACTED}`,
  },
];

/** Scrub every known secret shape out of a string. */
export function scrubSecrets(text: string): string {
  if (!text) return text;
  let out = text;
  for (const { pattern, replacement } of SECRET_VALUE_PATTERNS) {
    // Patterns are shared across calls; reset lastIndex for /g regexes.
    pattern.lastIndex = 0;
    out = out.replace(pattern, replacement);
  }
  return out;
}

/** True when a structured log field name must never expose its value. */
export function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key.replace(/([a-z0-9])([A-Z])/g, '$1_$2'));
}

/**
 * Scrub a log-field object: sensitive keys are masked outright and every
 * string value is passed through {@link scrubSecrets}. Non-string scalars are
 * kept; nested objects are reduced to `[OBJECT]` so nothing deep can smuggle
 * a credential past the value patterns.
 */
export function scrubLogFields(
  fields: Record<string, unknown>,
): Record<string, string | number | boolean | null> {
  const out: Record<string, string | number | boolean | null> = Object.create(null);
  // Never invoke provider-controlled accessors or a toJSON hook.
  for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(fields)).slice(
    0,
    64,
  )) {
    if (!descriptor.enumerable) continue;
    const value = 'value' in descriptor ? descriptor.value : '[OBJECT]';
    if (isSensitiveKey(key)) {
      out[key] = REDACTED;
      continue;
    }
    if (typeof value === 'string') {
      out[key] = scrubSecrets(value);
    } else if (typeof value === 'number' || typeof value === 'boolean' || value === null) {
      out[key] = value;
    } else if (value === undefined) {
      continue;
    } else {
      out[key] = '[OBJECT]';
    }
  }
  return out;
}

/**
 * Return a copy of a structured plugin error whose message and detail values
 * are scrubbed. Used at every point where adapter-supplied error text enters a
 * result, a trace event, or the prompt block.
 */
export function scrubStructuredError(error: StructuredPluginError): StructuredPluginError {
  const safe = scrubLogFields(error as unknown as Record<string, unknown>);
  const detailsValue: unknown = Object.getOwnPropertyDescriptor(error, 'details')?.value;
  const details =
    detailsValue && typeof detailsValue === 'object'
      ? Object.fromEntries(
          Object.entries(scrubLogFields(detailsValue as Record<string, unknown>)).filter(
            (entry): entry is [string, string | number | boolean] => entry[1] !== null,
          ),
        )
      : undefined;
  // Project the public contract, never spread upstream SDK objects (headers,
  // request config, causes, stack, cyclic details and toJSON can contain keys).
  return {
    code: PLUGIN_ERROR_CODES.includes(safe.code as StructuredPluginError['code'])
      ? (safe.code as StructuredPluginError['code'])
      : 'INTERNAL_ERROR',
    message: typeof safe.message === 'string' ? safe.message : 'The provider request failed.',
    retryable: safe.retryable === true,
    ...(typeof safe.providerId === 'string'
      ? { providerId: safe.providerId as StructuredPluginError['providerId'] }
      : {}),
    ...(typeof safe.toolName === 'string' ? { toolName: safe.toolName } : {}),
    ...(typeof safe.stepId === 'string' ? { stepId: safe.stepId } : {}),
    ...(details ? { details } : {}),
  };
}

/**
 * Fixed-shape description of an unknown thrown value, safe to log: the error
 * name (or type) plus a scrubbed message. Stacks are never included.
 */
export function safeErrorDescription(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return {
      name: scrubSecrets(error.name).slice(0, 100),
      message: scrubSecrets(error.message).slice(0, 500),
    };
  }
  return { name: typeof error, message: REDACTED };
}
