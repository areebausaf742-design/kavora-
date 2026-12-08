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
import type { StructuredPluginError } from '@/server/plugins/contracts';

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
  return SENSITIVE_KEY_RE.test(key);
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
  const out: Record<string, string | number | boolean | null> = {};
  for (const [key, value] of Object.entries(fields)) {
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
export function scrubStructuredError<T extends StructuredPluginError>(error: T): T {
  const details =
    error.details && typeof error.details === 'object'
      ? Object.fromEntries(
          Object.entries(error.details).map(([key, value]) => [
            key,
            isSensitiveKey(key) ? REDACTED : typeof value === 'string' ? scrubSecrets(value) : value,
          ]),
        )
      : error.details;
  return {
    ...error,
    message: scrubSecrets(error.message),
    ...(details ? { details } : {}),
  };
}

/**
 * Fixed-shape description of an unknown thrown value, safe to log: the error
 * name (or type) plus a scrubbed message. Stacks are never included.
 */
export function safeErrorDescription(error: unknown): { name: string; message: string } {
  if (error instanceof Error) {
    return { name: error.name, message: scrubSecrets(error.message).slice(0, 500) };
  }
  return { name: typeof error, message: REDACTED };
}
