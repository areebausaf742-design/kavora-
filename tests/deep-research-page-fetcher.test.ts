// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import {
  assertPublicHostname,
  fetchFullPage,
  htmlToText,
  isBlockedIpLiteral,
  isPrivateIPv4,
  isPrivateIPv6,
  parseIPv4,
  parseIPv6,
} from '@/server/search/page-fetcher';

const PUBLIC_LOOKUP = async () => ['93.184.216.34'];

function htmlResponse(html: string, init: { status?: number; headers?: Record<string, string> } = {}): Response {
  return new Response(html, {
    status: init.status ?? 200,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      ...(init.headers ?? {}),
    },
  });
}

const ARTICLE_HTML = `<!doctype html><html><head><title>Nimbus Field Report — Example News</title></head>
<body><header>Site nav should vanish</header>
<main>
<article>
<p>The Nimbus battery achieved an energy density of 412 watt-hours per kilogram during its 2025 validation run at the Grenoble facility, according to the project lead.</p>
<p>Independent reviewers reproduced the headline number under IEC 62660-3 test conditions and published their dataset alongside the manufacturer summary.</p>
</article>
</main>
<aside>Sidebar promos should vanish</aside>
<script>window.__tracker = "secret-page-script-text";</script>
<style>.hero { color: red; }</style>
</body></html>`;

describe('IP literal classification', () => {
  it('rejects private, loopback, link-local, CGNAT and reserved IPv4 ranges', () => {
    for (const ip of [
      '10.0.0.1', '10.255.255.255', '127.0.0.1', '127.5.5.5', '0.1.2.3',
      '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254',
      '100.64.0.1', '100.127.255.254', '192.0.0.1', '192.0.2.1',
      '198.18.0.1', '198.19.255.1', '198.51.100.7', '203.0.113.9',
      '224.0.0.1', '255.255.255.255',
    ]) {
      expect(isPrivateIPv4(ip), ip).toBe(true);
      expect(isBlockedIpLiteral(ip), ip).toBe(true);
    }
  });

  it('accepts public IPv4 addresses', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '151.101.1.69']) {
      expect(isPrivateIPv4(ip), ip).toBe(false);
      expect(isBlockedIpLiteral(ip), ip).toBe(false);
    }
  });

  it('parses and rejects IPv6 loopback, link-local, unique-local and multicast', () => {
    for (const ip of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:10.1.2.3', '64:ff9b::a9fe:a9fe', 'ff02::1']) {
      expect(isPrivateIPv6(ip), ip).toBe(true);
      expect(isBlockedIpLiteral(`[${ip}]`), ip).toBe(true);
    }
    expect(isPrivateIPv6('2606:4700:4700::1111')).toBe(false);
    expect(parseIPv6('::ffff:127.0.0.1')).not.toBeNull();
    expect(parseIPv6('not-an-ip')).toBeNull();
  });

  it('parses dotted IPv4 only when every octet is valid', () => {
    expect(parseIPv4('192.168.0.1')).toEqual([192, 168, 0, 1]);
    expect(parseIPv4('256.1.1.1')).toBeNull();
    expect(parseIPv4('10.0.0')).toBeNull();
  });
});

describe('assertPublicHostname', () => {
  it('rejects loopback, metadata and internal-sounding hostnames outright', async () => {
    for (const host of [
      'localhost', 'foo.localhost', 'metadata', 'metadata.google.internal',
      'instance-data.ec2.internal', 'printer.local', 'corp.internal',
    ]) {
      const check = await assertPublicHostname(host, PUBLIC_LOOKUP);
      expect(check.ok, host).toBe(false);
    }
  });

  it('rejects IP literals without needing DNS', async () => {
    const check = await assertPublicHostname('169.254.169.254', PUBLIC_LOOKUP);
    expect(check).toEqual({ ok: false, error: 'forbidden_host' });
  });

  it('rejects DNS answers containing a single private address', async () => {
    const check = await assertPublicHostname('public-looking.example.com', async () => [
      '93.184.216.34',
      '10.0.0.8',
    ]);
    expect(check).toEqual({ ok: false, error: 'forbidden_host' });
  });

  it('fails closed when DNS resolution errors', async () => {
    const check = await assertPublicHostname('unresolvable.example.com', async () => {
      throw new Error('ENOTFOUND');
    });
    expect(check).toEqual({ ok: false, error: 'forbidden_host' });
  });

  it('accepts a host whose DNS answers are all public', async () => {
    const check = await assertPublicHostname('example.com', PUBLIC_LOOKUP);
    expect(check.ok).toBe(true);
  });
});

describe('htmlToText', () => {
  it('extracts main-content text and drops chrome, scripts, styles and comments', () => {
    const text = htmlToText(ARTICLE_HTML);
    expect(text).toContain('412 watt-hours per kilogram');
    expect(text).toContain('IEC 62660-3');
    expect(text).not.toContain('secret-page-script-text');
    expect(text).not.toContain('Sidebar promos');
    expect(text).not.toContain('Site nav');
    expect(text).not.toContain('<p>');
  });

  it('decodes named and numeric entities', () => {
    const text = htmlToText('<html><body><main>' + 'AT&amp;T &#8212; grew &quot;412 Wh/kg&quot; &#x2014; again &copy; 2026'.padEnd(240, ' padding') + '</main></body></html>');
    expect(text).toContain('AT&T — grew "412 Wh/kg" — again © 2026');
  });

  it('caps output at maxChars', () => {
    const big = `<html><body><main>${'word '.repeat(5_000)}</main></body></html>`;
    expect(htmlToText(big, 200).length).toBeLessThanOrEqual(200);
  });
});

describe('fetchFullPage', () => {
  it('fetches, extracts and returns page text with a title', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => htmlResponse(ARTICLE_HTML));
    const result = await fetchFullPage('https://example.com/field-report', {
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      now: () => Date.parse('2026-11-30T12:00:00.000Z'),
    });
    expect(result.ok).toBe(true);
    expect(result.text).toContain('412 watt-hours per kilogram');
    expect(result.title).toContain('Nimbus Field Report');
    expect(result.retrievedAt).toBe('2026-11-30T12:00:00.000Z');
    expect(result.bytes).toBeGreaterThan(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Credentials must never leak into the outbound request.
    const [, init] = fetchMock.mock.calls[0]!;
    expect(String((init?.headers as Record<string, string>)['User-Agent'])).not.toContain('key');
  });

  it('rejects non-http(s) and credential-bearing URLs before any network call', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    for (const url of ['javascript:alert(1)', 'ftp://example.com/x', 'https://user:pass@example.com/']) {
      const result = await fetchFullPage(url, { fetchImpl: fetchMock, lookup: PUBLIC_LOOKUP });
      expect(result.ok, url).toBe(false);
      expect(['invalid_url', 'forbidden_host']).toContain(result.error);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks a redirect into a private/metadata address at the redirect hop', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, {
        status: 301,
        headers: { location: 'http://169.254.169.254/latest/meta-data' },
      }),
    );
    const result = await fetchFullPage('https://example.com/start', {
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
    });
    expect(result).toMatchObject({ ok: false, error: 'forbidden_host' });
    // One request to the public origin, then the poisoned redirect target is refused.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks a redirect whose DNS answers include a private address', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, { status: 302, headers: { location: 'https://internal.example.com/' } }),
    );
    const lookup = vi.fn(async (host: string) =>
      host === 'internal.example.com' ? ['192.168.0.15'] : ['93.184.216.34'],
    );
    const result = await fetchFullPage('https://example.com/start', { fetchImpl: fetchMock, lookup });
    expect(result).toMatchObject({ ok: false, error: 'forbidden_host' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('follows a bounded chain of public redirects', async () => {
    let calls = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(null, { status: 301, headers: { location: '/step-2' } });
      }
      return htmlResponse(ARTICLE_HTML);
    });
    const result = await fetchFullPage('https://example.com/start', { fetchImpl: fetchMock, lookup: PUBLIC_LOOKUP });
    expect(result.ok).toBe(true);
    expect(result.redirects).toHaveLength(1);
  });

  it('gives up after too many redirect hops', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, { status: 301, headers: { location: '/again' } }),
    );
    const result = await fetchFullPage('https://example.com/start', {
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      maxRedirects: 3,
    });
    expect(result).toMatchObject({ ok: false, error: 'too_many_redirects' });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('enforces the byte cap and reports too_large', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => htmlResponse('x'.repeat(10_000)));
    const result = await fetchFullPage('https://example.com/huge', {
      fetchImpl: fetchMock,
      lookup: PUBLIC_LOOKUP,
      maxBytes: 1_000,
    });
    expect(result).toMatchObject({ ok: false, error: 'too_large' });
  });

  it('refuses non-HTML content types', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response('%PDF-1.4 fake', { status: 200, headers: { 'content-type': 'application/pdf' } }),
    );
    const result = await fetchFullPage('https://example.com/paper.pdf', { fetchImpl: fetchMock, lookup: PUBLIC_LOOKUP });
    expect(result).toMatchObject({ ok: false, error: 'not_html' });
  });

  it('maps upstream HTTP failures to http_error', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response('boom', { status: 503 }));
    const result = await fetchFullPage('https://example.com/down', { fetchImpl: fetchMock, lookup: PUBLIC_LOOKUP });
    expect(result).toMatchObject({ ok: false, error: 'http_error', status: 503 });
  });

  it('maps an abort-like failure from fetch to timeout', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    const result = await fetchFullPage('https://example.com/slow', { fetchImpl: fetchMock, lookup: PUBLIC_LOOKUP });
    expect(result).toMatchObject({ ok: false, error: 'timeout' });
  });

  it('never follows marketplace-style open redirects to credentials-in-URL targets', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(null, { status: 301, headers: { location: 'https://user:pass@example.org/steal' } }),
    );
    const result = await fetchFullPage('https://example.com/redirect', { fetchImpl: fetchMock, lookup: PUBLIC_LOOKUP });
    expect(result.ok).toBe(false);
    expect(['invalid_url', 'forbidden_host']).toContain(result.error);
  });
});
