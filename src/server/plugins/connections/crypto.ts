/**
 * Authenticated encryption at rest (AES-256-GCM) and OAuth 2.0 / PKCE S256
 * cryptographic primitives for Kavora plugin connections.
 *
 * Security properties:
 * - Server-only key from `KAVORA_PLUGIN_ENCRYPTION_KEY` (strictly 32 decoded bytes:
 *   64-char hex or base64/base64url). Fails closed when missing or invalid.
 * - Rejects configuration if `NEXT_PUBLIC_KAVORA_PLUGIN_ENCRYPTION_KEY` is set or
 *   if the encryption key value is duplicated in any `NEXT_PUBLIC_*` variable.
 * - Supports zero-downtime key rotation via `KAVORA_PLUGIN_ENCRYPTION_KEY_PREVIOUS`
 *   (comma-separated decrypt-only keys).
 * - Fresh 96-bit CSPRNG IV per encryption, 128-bit authentication tag.
 * - Contextual AAD binds every ciphertext to its exact owner, provider, and
 *   purpose so cross-owner, cross-provider, or column-swap attacks fail tag verification.
 * - Never includes raw key material or plaintext secrets in errors or logs.
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { PluginConnectionError } from './errors';
import type { EnvSource, PluginProviderId } from './types';

export const PLUGIN_ENCRYPTION_KEY_ENV = 'KAVORA_PLUGIN_ENCRYPTION_KEY';
export const PLUGIN_ENCRYPTION_KEY_PREVIOUS_ENV = 'KAVORA_PLUGIN_ENCRYPTION_KEY_PREVIOUS';
export const FORBIDDEN_PUBLIC_ENCRYPTION_KEY_ENV = 'NEXT_PUBLIC_KAVORA_PLUGIN_ENCRYPTION_KEY';

export const OAUTH_BINDING_COOKIE_NAME = 'kavora_plugin_oauth';
export const OAUTH_STATE_TTL_SECONDS = 600; // 10 minutes

const ENVELOPE_VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;
const HEX_KEY_RE = /^[0-9a-fA-F]{64}$/;
const B64_KEY_RE = /^[A-Za-z0-9+/_-]{43,44}={0,2}$/;
const KEY_ID_RE = /^[0-9a-f]{8}$/;
const B64URL_RE = /^[A-Za-z0-9_-]+$/;

interface ParsedKey {
  bytes: Buffer;
  keyId: string;
}

function computeKeyId(keyBytes: Buffer): string {
  return createHash('sha256')
    .update('kavora-plugin-kid:')
    .update(keyBytes)
    .digest('hex')
    .slice(0, 8);
}

function parseKeyMaterial(raw: string | undefined): ParsedKey | null {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;

  let bytes: Buffer | null = null;
  if (HEX_KEY_RE.test(trimmed)) {
    bytes = Buffer.from(trimmed, 'hex');
  } else if (B64_KEY_RE.test(trimmed)) {
    const normalized = trimmed.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
    const decoded = Buffer.from(padded, 'base64');
    // Confirm canonical round-trip without garbage trailing bits.
    if (
      decoded.length === KEY_BYTES &&
      decoded.toString('base64').replace(/=+$/, '') === normalized.replace(/=+$/, '')
    ) {
      bytes = decoded;
    }
  }

  if (!bytes || bytes.length !== KEY_BYTES) return null;
  return { bytes, keyId: computeKeyId(bytes) };
}

function hasPublicKeyExposure(env: EnvSource, rawKeys: readonly string[]): boolean {
  const direct = env[FORBIDDEN_PUBLIC_ENCRYPTION_KEY_ENV]?.trim();
  if (direct && direct.length > 0) return true;

  const secretSet = new Set(rawKeys.map((k) => k.trim()).filter(Boolean));
  if (secretSet.size === 0) return false;

  for (const [envKey, value] of Object.entries(env)) {
    if (!envKey.startsWith('NEXT_PUBLIC_')) continue;
    const trimmed = typeof value === 'string' ? value.trim() : '';
    if (trimmed && secretSet.has(trimmed)) return true;
  }
  return false;
}

function parsePreviousRawKeys(env: EnvSource): string[] {
  const raw = env[PLUGIN_ENCRYPTION_KEY_PREVIOUS_ENV]?.trim();
  if (!raw) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export type EncryptionConfigCheck =
  | { ok: true; keyId: string }
  | { ok: false; reason: 'missing' | 'invalid' | 'exposed_public' };

export function validatePluginEncryptionConfig(env: EnvSource = process.env): EncryptionConfigCheck {
  const rawPrimary = env[PLUGIN_ENCRYPTION_KEY_ENV]?.trim() ?? '';
  const rawPrevious = parsePreviousRawKeys(env);

  if (hasPublicKeyExposure(env, [rawPrimary, ...rawPrevious])) {
    return { ok: false, reason: 'exposed_public' };
  }
  if (!rawPrimary) {
    return { ok: false, reason: 'missing' };
  }
  const primary = parseKeyMaterial(rawPrimary);
  if (!primary) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, keyId: primary.keyId };
}

export function isPluginEncryptionConfigured(env: EnvSource = process.env): boolean {
  return validatePluginEncryptionConfig(env).ok;
}

function resolveKeyring(env: EnvSource): { primary: ParsedKey; previous: ParsedKey[] } {
  const rawPrimary = env[PLUGIN_ENCRYPTION_KEY_ENV]?.trim() ?? '';
  const rawPrevious = parsePreviousRawKeys(env);

  if (hasPublicKeyExposure(env, [rawPrimary, ...rawPrevious])) {
    throw new PluginConnectionError(
      'ENCRYPTION_UNAVAILABLE',
      'Plugin credential encryption is misconfigured and cannot operate safely.',
      { status: 503 },
    );
  }
  const primary = parseKeyMaterial(rawPrimary);
  if (!primary) {
    throw new PluginConnectionError(
      'ENCRYPTION_UNAVAILABLE',
      'Plugin credential encryption is not configured on this deployment.',
      { status: 503 },
    );
  }

  const seenIds = new Set<string>([primary.keyId]);
  const previous: ParsedKey[] = [];
  for (const candidate of rawPrevious) {
    const parsed = parseKeyMaterial(candidate);
    if (!parsed || seenIds.has(parsed.keyId)) continue;
    seenIds.add(parsed.keyId);
    previous.push(parsed);
  }

  return { primary, previous };
}

export function buildTokenAad(
  kind: 'access_token' | 'refresh_token',
  ownerId: string,
  provider: PluginProviderId,
): string {
  return `kavora:plugin:v1:${kind}:${ownerId}:${provider}`;
}

export function buildPkceAad(
  ownerId: string,
  provider: PluginProviderId,
  stateHash: string,
): string {
  return `kavora:plugin:v1:pkce_verifier:${ownerId}:${provider}:${stateHash}`;
}

/** Encrypt a secret string using AES-256-GCM bound to contextual AAD. */
export function encryptSecret(
  plaintext: string,
  aad: string,
  env: EnvSource = process.env,
): { envelope: string; keyId: string } {
  if (typeof plaintext !== 'string' || plaintext.length === 0) {
    throw new PluginConnectionError('INTERNAL_ERROR', 'Cannot encrypt an empty secret.', {
      status: 500,
    });
  }
  const { primary } = resolveKeyring(env);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, primary.bytes, iv, {
    authTagLength: AUTH_TAG_BYTES,
  });
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  const envelope = [
    ENVELOPE_VERSION,
    primary.keyId,
    iv.toString('base64url'),
    authTag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join(':');

  return { envelope, keyId: primary.keyId };
}

function tryDecryptWithKey(
  key: ParsedKey,
  iv: Buffer,
  authTag: Buffer,
  ciphertext: Buffer,
  aad: string,
): string | null {
  try {
    const decipher = createDecipheriv(ALGORITHM, key.bytes, iv, {
      authTagLength: AUTH_TAG_BYTES,
    });
    decipher.setAAD(Buffer.from(aad, 'utf8'));
    decipher.setAuthTag(authTag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch {
    return null;
  }
}

/** Decrypt a versioned AES-256-GCM envelope and verify its AAD binding. */
export function decryptSecret(
  envelope: string,
  aad: string,
  env: EnvSource = process.env,
): { plaintext: string; keyId: string; needsReencryption: boolean } {
  const { primary, previous } = resolveKeyring(env);
  const parts = typeof envelope === 'string' ? envelope.split(':') : [];
  if (parts.length !== 5) {
    throw new PluginConnectionError(
      'ENCRYPTION_UNAVAILABLE',
      'Stored credential could not be decrypted.',
      { status: 500 },
    );
  }
  const [version, keyId, ivB64, tagB64, ctB64] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (
    version !== ENVELOPE_VERSION ||
    !KEY_ID_RE.test(keyId) ||
    !B64URL_RE.test(ivB64) ||
    !B64URL_RE.test(tagB64) ||
    !B64URL_RE.test(ctB64)
  ) {
    throw new PluginConnectionError(
      'ENCRYPTION_UNAVAILABLE',
      'Stored credential envelope is invalid.',
      { status: 500 },
    );
  }

  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const ciphertext = Buffer.from(ctB64, 'base64url');
  if (
    iv.length !== IV_BYTES ||
    authTag.length !== AUTH_TAG_BYTES ||
    ciphertext.length === 0 ||
    iv.toString('base64url') !== ivB64 ||
    authTag.toString('base64url') !== tagB64 ||
    ciphertext.toString('base64url') !== ctB64
  ) {
    throw new PluginConnectionError(
      'ENCRYPTION_UNAVAILABLE',
      'Stored credential envelope length or encoding is invalid.',
      { status: 500 },
    );
  }

  // Try matching keyId first, then remaining keys in priority order.
  const ordered: Array<{ key: ParsedKey; isPrimary: boolean }> = [
    { key: primary, isPrimary: true },
    ...previous.map((key) => ({ key, isPrimary: false })),
  ].sort((a, b) => Number(b.key.keyId === keyId) - Number(a.key.keyId === keyId));

  for (const entry of ordered) {
    const decrypted = tryDecryptWithKey(entry.key, iv, authTag, ciphertext, aad);
    if (decrypted !== null) {
      return {
        plaintext: decrypted,
        keyId: entry.key.keyId,
        needsReencryption: !entry.isPrimary,
      };
    }
  }

  throw new PluginConnectionError(
    'ENCRYPTION_UNAVAILABLE',
    'Stored credential failed integrity verification.',
    { status: 500 },
  );
}

/** Deterministic SHA-256 hex digest for storing high-entropy opaque tokens safely. */
export function hashOpaqueToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/** Constant-time UTF-8 string comparison. */
export function safeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/** 256-bit CSPRNG OAuth state (43 base64url characters). */
export function generateOAuthState(): string {
  return randomBytes(32).toString('base64url');
}

/** RFC 7636 PKCE S256 verifier (43 unreserved chars) & SHA-256 challenge. */
export function generatePkcePair(): { verifier: string; challenge: string; method: 'S256' } {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
  return { verifier, challenge, method: 'S256' };
}

/** 256-bit CSPRNG browser binding cookie value (prevents OAuth login CSRF). */
export function generateBrowserBindingToken(): string {
  return randomBytes(32).toString('base64url');
}

export function buildOAuthBindingSetCookie(
  token: string,
  maxAgeSeconds: number = OAUTH_STATE_TTL_SECONDS,
): string {
  const expires = new Date(Date.now() + maxAgeSeconds * 1000).toUTCString();
  return `${OAUTH_BINDING_COOKIE_NAME}=${token}; Path=/api/tools; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}; Expires=${expires}`;
}

export function buildClearOAuthBindingSetCookie(): string {
  return `${OAUTH_BINDING_COOKIE_NAME}=; Path=/api/tools; HttpOnly; Secure; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

export function parseOAuthBindingCookie(cookieHeader: string | null): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(`${OAUTH_BINDING_COOKIE_NAME}=`)) {
      const value = trimmed.slice(OAUTH_BINDING_COOKIE_NAME.length + 1).trim();
      if (value.length >= 16 && value.length <= 256 && B64URL_RE.test(value)) {
        return value;
      }
      return null;
    }
  }
  return null;
}
