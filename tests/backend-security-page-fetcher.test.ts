// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { assertPublicHostname, fetchFullPage, isBlockedIpLiteral } from '@/server/search/page-fetcher';

describe('external page security boundary', () => {
  it('rejects malformed DNS answers and tunneled private addresses', async () => {
    for (const address of ['not-an-address', '2002:7f00:1::1', '2001:0:1234::1', '64:ff9b:1::1', '::127.0.0.1']) {
      expect((await assertPublicHostname('example.com', async () => [address])).ok, address).toBe(false);
    }
    expect(isBlockedIpLiteral('2606:4700:4700::1111')).toBe(false);
    expect((await assertPublicHostname('example.com', async () => ['8.8.8.8'])).ok).toBe(true);
  });

  it('bounds a stalled DNS lookup before any request is made', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await fetchFullPage('https://example.com/', {
      lookup: () => new Promise(() => {}), fetchImpl, timeoutMs: 20,
    });
    expect(result.error).toBe('timeout');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects an unsafe redirect even after an allowed first hop', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/' } }));
    const result = await fetchFullPage('https://example.com/', { lookup: async () => ['8.8.8.8'], fetchImpl });
    expect(result.error).toBe('forbidden_host');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});
