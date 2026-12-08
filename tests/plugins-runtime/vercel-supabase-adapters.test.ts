// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  SupabaseAdapter,
  VercelAdapter,
} from '@/server/plugins/adapters/first-party';

const OWNER_ID = 'e30dc254-3b77-4da7-a6c3-c59e2e8d0a0a';

function connection(providerId: 'vercel' | 'supabase') {
  return {
    connectionId: `${providerId}-connection`,
    providerId,
    ownerId: OWNER_ID,
    state: 'connected' as const,
    credentialHandle: `${providerId}-credential-handle`,
    grantedScopes: [],
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

afterEach(() => vi.unstubAllGlobals());

describe('Vercel and Supabase first-party read adapters', () => {
  it('reads recent Vercel deployments with a bounded limit and optional project filter', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({
        deployments: [{ uid: 'dpl_123', name: 'storefront', state: 'READY' }],
        pagination: { count: 1 },
      }),
    );
    vi.stubGlobal('fetch', fetch);

    const adapter = new VercelAdapter();
    const result = await adapter.invoke({
      connection: connection('vercel'),
      credential: { credentialHandle: 'vercel-credential-handle', accessToken: 'vercel-test-token' },
      toolName: 'deployments.list',
      args: { projectId: 'prj_storefront', limit: 7 },
      traceId: 'vercel-adapter-test',
    });

    expect(result).toMatchObject({
      ok: true,
      output: { data: { deployments: [{ uid: 'dpl_123', state: 'READY' }] } },
    });
    const [requestUrl, requestInit] = fetch.mock.calls[0]!;
    const url = new URL(String(requestUrl));
    expect(url.origin + url.pathname).toBe('https://api.vercel.com/v6/deployments');
    expect(url.searchParams.get('projectId')).toBe('prj_storefront');
    expect(url.searchParams.get('limit')).toBe('7');
    expect(requestInit?.method ?? 'GET').toBe('GET');
    expect(new Headers(requestInit?.headers).get('Authorization')).toBe(
      'Bearer vercel-test-token',
    );
    expect(requestInit).toMatchObject({ cache: 'no-store', redirect: 'error' });
    expect(JSON.stringify(result)).not.toContain('vercel-test-token');
  });

  it('reads Supabase organizations and projects using only the connected bearer token', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async (input, init) => {
      const url = new URL(String(input));
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer supabase-test-token');
      if (url.pathname === '/v1/organizations') {
        return jsonResponse([{ id: 'org_123', name: 'Acme', slug: 'acme' }]);
      }
      if (url.pathname === '/v1/projects') {
        return jsonResponse([{ id: 'project_ref_123', name: 'Production', region: 'us-east-1' }]);
      }
      throw new Error(`Unexpected Supabase API path: ${url.pathname}`);
    });
    vi.stubGlobal('fetch', fetch);

    const adapter = new SupabaseAdapter();
    const orgs = await adapter.invoke({
      connection: connection('supabase'),
      credential: {
        credentialHandle: 'supabase-credential-handle',
        accessToken: 'supabase-test-token',
      },
      toolName: 'organizations.list',
      args: {},
      traceId: 'supabase-organizations-test',
    });
    const projects = await adapter.invoke({
      connection: connection('supabase'),
      credential: {
        credentialHandle: 'supabase-credential-handle',
        accessToken: 'supabase-test-token',
      },
      toolName: 'projects.list',
      args: { organizationSlug: 'acme' },
      traceId: 'supabase-projects-test',
    });

    expect(orgs).toMatchObject({
      ok: true,
      output: { data: [{ id: 'org_123', slug: 'acme' }] },
    });
    expect(projects).toMatchObject({
      ok: true,
      output: { data: [{ id: 'project_ref_123', name: 'Production' }] },
    });
    const firstUrl = new URL(String(fetch.mock.calls[0]![0]));
    const secondUrl = new URL(String(fetch.mock.calls[1]![0]));
    expect(firstUrl.origin + firstUrl.pathname).toBe('https://api.supabase.com/v1/organizations');
    expect(secondUrl.origin + secondUrl.pathname).toBe('https://api.supabase.com/v1/projects');
    expect(secondUrl.searchParams.get('organization_slug')).toBe('acme');
    expect(fetch.mock.calls.every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true);
    expect(JSON.stringify([orgs, projects])).not.toContain('supabase-test-token');
  });

  it('returns a safe structured error when either provider rejects a read request', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(
      jsonResponse({ error: 'unauthorized' }, 401),
    );
    vi.stubGlobal('fetch', fetch);

    const vercelResult = await new VercelAdapter().invoke({
      connection: connection('vercel'),
      credential: { credentialHandle: 'vercel-credential-handle', accessToken: 'v-token' },
      toolName: 'deployments.list',
      args: {},
      traceId: 'vercel-auth-failure-test',
    });
    const supabaseResult = await new SupabaseAdapter().invoke({
      connection: connection('supabase'),
      credential: { credentialHandle: 'supabase-credential-handle', accessToken: 's-token' },
      toolName: 'organizations.list',
      args: {},
      traceId: 'supabase-auth-failure-test',
    });

    expect(vercelResult).toMatchObject({
      ok: false,
      error: { code: 'PROVIDER_AUTH', providerId: 'vercel' },
    });
    expect(supabaseResult).toMatchObject({
      ok: false,
      error: { code: 'PROVIDER_AUTH', providerId: 'supabase' },
    });
    expect(JSON.stringify([vercelResult, supabaseResult])).not.toMatch(/v-token|s-token/);
  });
});
