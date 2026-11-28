// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import nextConfig from '../next.config';
import { GET as getTools, POST as postTools, resetToolsGuards, toolsRateLimiter } from '@/app/api/tools/route';
import { POST as postResearch, resetResearchGuards, researchRateLimiter } from '@/app/api/research/route';
import * as researchEngine from '@/features/research/research-engine';
import * as toolRegistry from '@/server/tools/tool-registry';
import { resetRateLimitStore } from '@/lib/ai/rate-limit';

const TOOLS_IP = '203.0.113.74';
const RESEARCH_IP = '203.0.113.75';
const API_SECRET = 'sk-internal-upstream-secret-123456';

function anonymousRequest(url: string, ip: string, body?: unknown): Request {
  return new Request(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      'content-type': 'application/json',
      'x-real-ip': ip,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

beforeEach(() => {
  resetRateLimitStore();
  resetToolsGuards();
  resetResearchGuards();
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  vi.stubEnv('KAVORA_SERVER_PROVIDERS', 'on');
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('production HTTP security headers', () => {
  it('configures baseline headers globally and preserves microphone for voice', async () => {
    const rules = await nextConfig.headers?.();
    expect(rules).toBeDefined();
    const rule = rules?.find((entry) => entry.source === '/(.*)');
    expect(rule).toBeDefined();
    const headers = new Map(rule?.headers.map(({ key, value }) => [key.toLowerCase(), value]));
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('DENY');
    expect(headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('permissions-policy')).toContain('camera=()');
    expect(headers.get('permissions-policy')).toContain('geolocation=()');
    expect(headers.get('permissions-policy')).toContain('payment=()');
    expect(headers.get('permissions-policy')).toContain('usb=()');
    expect(headers.get('permissions-policy')).toContain('microphone=(self)');
  });
});

describe('anonymous IP rate limits and sanitized failures', () => {
  it('rate-limits cookie-less /api/tools GET requests by platform IP using checkAsync', async () => {
    const observedKeys: string[] = [];
    const checkAsync = toolsRateLimiter.checkAsync.bind(toolsRateLimiter);
    vi.spyOn(toolsRateLimiter, 'checkAsync').mockImplementation(async (key) => {
      observedKeys.push(key);
      return checkAsync(key);
    });

    let lastResponse: Response | undefined;
    for (let attempt = 0; attempt < 31; attempt += 1) {
      lastResponse = await getTools(anonymousRequest('http://localhost/api/tools', TOOLS_IP));
    }

    expect(lastResponse?.status).toBe(429);
    expect(observedKeys).toHaveLength(31);
    expect(observedKeys.every((key) => key === TOOLS_IP)).toBe(true);
    expect(lastResponse?.headers.get('cache-control')).toBe('no-store');
  });

  it('rate-limits cookie-less /api/research requests by platform IP using checkAsync', async () => {
    const observedKeys: string[] = [];
    const checkAsync = researchRateLimiter.checkAsync.bind(researchRateLimiter);
    vi.spyOn(researchRateLimiter, 'checkAsync').mockImplementation(async (key) => {
      observedKeys.push(key);
      return checkAsync(key);
    });

    let lastResponse: Response | undefined;
    for (let attempt = 0; attempt < 21; attempt += 1) {
      lastResponse = await postResearch(
        anonymousRequest('http://localhost/api/research', RESEARCH_IP, {
          query: 'How do distributed systems maintain consistency?',
          depth: 'deep',
        }),
      );
    }

    expect(lastResponse?.status).toBe(429);
    expect(observedKeys).toHaveLength(21);
    expect(observedKeys.every((key) => key === RESEARCH_IP)).toBe(true);
    expect(lastResponse?.headers.get('cache-control')).toBe('no-store');
  });

  it('sanitizes upstream failure details returned by tools execution', async () => {
    vi.spyOn(toolRegistry, 'executeServerTool').mockResolvedValue({
      ok: false,
      tool: 'fetch_live_intelligence',
      executionTimeMs: 12,
      error: {
        code: 'EXECUTION_ERROR',
        message: `upstream failed with Authorization: Bearer ${API_SECRET}\\n    at privateStackFrame`,
      },
    } as never);

    const response = await postTools(
      anonymousRequest('http://localhost/api/tools', TOOLS_IP, {
        tool: 'fetch_live_intelligence',
        input: { query: 'distributed consensus' },
      }),
    );
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(text).toContain('Tool execution failed.');
    expect(text).not.toContain(API_SECRET);
    expect(text).not.toContain('Authorization');
    expect(text).not.toContain('privateStackFrame');
  });

  it('returns a generic no-store research error when synthesis throws sensitive details', async () => {
    vi.spyOn(researchEngine, 'synthesizeResearch').mockImplementation(() => {
      throw new Error(`internal failure: Authorization: Bearer ${API_SECRET}\n    at privateStackFrame`);
    });

    const response = await postResearch(
      anonymousRequest('http://localhost/api/research', RESEARCH_IP, {
        query: 'How should a system protect credentials?',
        depth: 'deep',
      }),
    );
    const text = await response.text();

    expect(response.status).toBe(500);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(text).toContain('Research synthesis could not be completed.');
    expect(text).not.toContain(API_SECRET);
    expect(text).not.toContain('Authorization');
    expect(text).not.toContain('privateStackFrame');
  });
});
