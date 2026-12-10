import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubAdapter } from '@/server/plugins/adapters/first-party';
import { buildPromptBlock } from '@/server/plugins/runtime/verification';
import { KAVORA_SYSTEM_PROMPT } from '@/config/persona';

const connection = {
  connectionId: 'connection-1',
  providerId: 'github' as const,
  ownerId: 'owner',
  state: 'connected' as const,
  credentialHandle: 'handle',
  grantedScopes: [],
  createdAt: '2026-01-01',
};

afterEach(() => vi.unstubAllGlobals());

describe('GitHub plugin failure handling', () => {
  it.each([401, 403])(
    'passes a safe, actionable %i error to the model even with no findings',
    async (status) => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(new Response('secret upstream details', { status })),
      );
      const result = await new GitHubAdapter().invoke({
        connection,
        credential: { credentialHandle: 'handle', accessToken: 'secret-token' },
        toolName: 'repos.get',
        args: { owner: 'acme', repo: 'widget' },
        traceId: 'trace',
      });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('Expected failure');
      expect(result.error).toMatchObject({ code: 'PROVIDER_AUTH', retryable: false });
      const block = buildPromptBlock({
        findings: [],
        evidence: [],
        errors: [result.error],
        digest: '',
      });
      expect(block).toContain('reconnect');
      expect(block).not.toContain('secret');
    },
  );

  it('distinguishes exhausted GitHub rate limits from denied permission', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response('', { status: 403, headers: { 'x-ratelimit-remaining': '0' } }),
        ),
    );
    const result = await new GitHubAdapter().invoke({
      connection,
      credential: { credentialHandle: 'handle', accessToken: 'token' },
      toolName: 'repos.get',
      args: { owner: 'acme', repo: 'widget' },
      traceId: 'trace',
    });
    expect(result).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED', retryable: true } });
  });

  it('keeps the core system prompt concise and free of canned-reply instructions', () => {
    expect(KAVORA_SYSTEM_PROMPT).toContain('Kavora');
    expect(KAVORA_SYSTEM_PROMPT).toContain('Never give generic or canned replies');
  });
});
