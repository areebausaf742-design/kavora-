// @vitest-environment node
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  buildClearOAuthBindingSetCookie,
  buildOAuthBindingSetCookie,
  buildPkceAad,
  buildTokenAad,
  decryptSecret,
  encryptSecret,
  generateBrowserBindingToken,
  generateOAuthState,
  generatePkcePair,
  hashOpaqueToken,
  OAUTH_BINDING_COOKIE_NAME,
  parseOAuthBindingCookie,
  validatePluginEncryptionConfig,
} from '@/server/plugins/connections/crypto';
import {
  makeTestEncryptionKeyBase64,
  makeTestEncryptionKeyHex,
  USER_A_ID,
  USER_B_ID,
} from './helpers';

describe('plugin credential authenticated encryption (AES-256-GCM)', () => {
  it('encrypts and decrypts secrets using a 64-hex or 32-byte base64 key with unique random IVs', () => {
    const hexKey = makeTestEncryptionKeyHex();
    const aad = buildTokenAad('access_token', USER_A_ID, 'github');
    const secret = 'synthetic-access-token-value-123456';

    const first = encryptSecret(secret, aad, { KAVORA_PLUGIN_ENCRYPTION_KEY: hexKey });
    const second = encryptSecret(secret, aad, { KAVORA_PLUGIN_ENCRYPTION_KEY: hexKey });

    expect(first.envelope).toMatch(/^v1:[0-9a-f]{8}:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(first.envelope).not.toContain(secret);
    expect(first.envelope).not.toEqual(second.envelope);

    const decrypted = decryptSecret(first.envelope, aad, { KAVORA_PLUGIN_ENCRYPTION_KEY: hexKey });
    expect(decrypted.plaintext).toBe(secret);
    expect(decrypted.keyId).toBe(first.keyId);
    expect(decrypted.needsReencryption).toBe(false);

    const b64Key = makeTestEncryptionKeyBase64();
    const b64Enc = encryptSecret(secret, aad, { KAVORA_PLUGIN_ENCRYPTION_KEY: b64Key });
    expect(
      decryptSecret(b64Enc.envelope, aad, { KAVORA_PLUGIN_ENCRYPTION_KEY: b64Key }).plaintext,
    ).toBe(secret);
  });

  it('rejects tampered ciphertext, IV, auth tag, and mismatched owner/provider/kind AAD', () => {
    const key = makeTestEncryptionKeyHex();
    const env = { KAVORA_PLUGIN_ENCRYPTION_KEY: key };
    const aadA = buildTokenAad('access_token', USER_A_ID, 'github');
    const { envelope } = encryptSecret('synthetic-secret', aadA, env);

    // Cross-owner AAD must fail authentication
    expect(() =>
      decryptSecret(envelope, buildTokenAad('access_token', USER_B_ID, 'github'), env),
    ).toThrow();
    // Cross-provider AAD must fail
    expect(() =>
      decryptSecret(envelope, buildTokenAad('access_token', USER_A_ID, 'linear'), env),
    ).toThrow();
    // Token-kind swap AAD must fail
    expect(() =>
      decryptSecret(envelope, buildTokenAad('refresh_token', USER_A_ID, 'github'), env),
    ).toThrow();
    const flipFirstByte = (b64url: string): string => {
      const buf = Buffer.from(b64url, 'base64url');
      buf[0] = (buf[0] ?? 0) ^ 0x01;
      return buf.toString('base64url');
    };
    const parts = envelope.split(':');
    // Tampered IV must fail
    expect(() =>
      decryptSecret(
        [parts[0], parts[1], flipFirstByte(parts[2]!), parts[3], parts[4]].join(':'),
        aadA,
        env,
      ),
    ).toThrow();
    // Tampered auth tag must fail (actual bit flip + non-canonical trailing padding bit)
    expect(() =>
      decryptSecret(
        [parts[0], parts[1], parts[2], flipFirstByte(parts[3]!), parts[4]].join(':'),
        aadA,
        env,
      ),
    ).toThrow();
    const nonCanonicalTag =
      parts[3]!.slice(0, -1) + (parts[3]!.endsWith('A') ? 'B' : 'A');
    expect(() =>
      decryptSecret(
        [parts[0], parts[1], parts[2], nonCanonicalTag, parts[4]].join(':'),
        aadA,
        env,
      ),
    ).toThrow();
    // Tampered ciphertext must fail
    expect(() =>
      decryptSecret(
        [parts[0], parts[1], parts[2], parts[3], flipFirstByte(parts[4]!)].join(':'),
        aadA,
        env,
      ),
    ).toThrow();
  });

  it('supports key rotation via KAVORA_PLUGIN_ENCRYPTION_KEY_PREVIOUS without leaking key bytes', () => {
    const oldKey = makeTestEncryptionKeyHex();
    const newKey = makeTestEncryptionKeyHex();
    const aad = buildPkceAad(USER_A_ID, 'vercel', hashOpaqueToken('state-1'));

    const encryptedWithOld = encryptSecret('verifier-token', aad, {
      KAVORA_PLUGIN_ENCRYPTION_KEY: oldKey,
    });

    const rotated = decryptSecret(encryptedWithOld.envelope, aad, {
      KAVORA_PLUGIN_ENCRYPTION_KEY: newKey,
      KAVORA_PLUGIN_ENCRYPTION_KEY_PREVIOUS: oldKey,
    });
    expect(rotated.plaintext).toBe('verifier-token');
    expect(rotated.needsReencryption).toBe(true);
  });

  it('fails closed when key is missing, wrong length, or duplicated into NEXT_PUBLIC_*', () => {
    const validKey = makeTestEncryptionKeyHex();

    expect(validatePluginEncryptionConfig({})).toEqual({ ok: false, reason: 'missing' });
    expect(
      validatePluginEncryptionConfig({ KAVORA_PLUGIN_ENCRYPTION_KEY: 'too-short' }),
    ).toEqual({ ok: false, reason: 'invalid' });
    expect(
      validatePluginEncryptionConfig({
        KAVORA_PLUGIN_ENCRYPTION_KEY: validKey,
        NEXT_PUBLIC_KAVORA_PLUGIN_ENCRYPTION_KEY: 'anything',
      }),
    ).toEqual({ ok: false, reason: 'exposed_public' });
    expect(
      validatePluginEncryptionConfig({
        KAVORA_PLUGIN_ENCRYPTION_KEY: validKey,
        NEXT_PUBLIC_SOME_OTHER_VAR: validKey,
      }),
    ).toEqual({ ok: false, reason: 'exposed_public' });

    let caughtMessage = '';
    try {
      encryptSecret('secret', 'aad', { KAVORA_PLUGIN_ENCRYPTION_KEY: 'short-canary-secret-key' });
    } catch (err) {
      caughtMessage = err instanceof Error ? err.message : String(err);
    }
    expect(caughtMessage).not.toContain('short-canary-secret-key');
  });

  it('generates RFC 7636 PKCE S256 verifier/challenge pairs, high-entropy state, and secure binding cookies', () => {
    const state1 = generateOAuthState();
    const state2 = generateOAuthState();
    expect(state1).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(state1).not.toBe(state2);

    const pkce = generatePkcePair();
    expect(pkce.method).toBe('S256');
    expect(pkce.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const expectedChallenge = createHash('sha256').update(pkce.verifier).digest('base64url');
    expect(pkce.challenge).toBe(expectedChallenge);

    const token = generateBrowserBindingToken();
    const setCookie = buildOAuthBindingSetCookie(token);
    expect(setCookie).toContain(`${OAUTH_BINDING_COOKIE_NAME}=${token}`);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/api/tools');
    expect(parseOAuthBindingCookie(`other=1; ${OAUTH_BINDING_COOKIE_NAME}=${token}`)).toBe(token);

    const clearCookie = buildClearOAuthBindingSetCookie();
    expect(clearCookie).toContain(`${OAUTH_BINDING_COOKIE_NAME}=;`);
    expect(clearCookie).toContain('Max-Age=0');
  });
});
