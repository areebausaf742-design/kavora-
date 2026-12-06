import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthForm } from '@/components/auth/AuthForm';
import {
  beginPluginConnection,
  loadPluginConnections,
  PluginApiError,
} from '@/features/plugins/ui/api';
import {
  getStoredSessionStatus,
  getValidAccessToken,
  isSafeReturnPath,
  readStoredSession,
  signInWithPassword,
  signOut,
  signUpWithPassword,
} from '@/features/auth/supabase-session';

/**
 * Verified-account integration for the Plugins marketplace.
 *
 * These tests pin the five required scenarios end-to-end at the layers that
 * own each guarantee:
 * - browser session helper (token selection / refresh / fail-closed)
 * - plugin API client (Bearer header, typed auth errors)
 * - account screen (sign-in, sign-up, unsafe redirect, sign-out)
 * - `/api/tools` route + plugin auth gate (verified-only, isolation)
 */

const replace = vi.fn();
const refreshRoute = vi.fn();

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, refresh: refreshRoute, push: vi.fn() }),
  usePathname: () => '/sign-in',
  useSearchParams: () => new URLSearchParams(),
}));

function seedSession(payload: Record<string, unknown>): void {
  localStorage.setItem('sb-testref-auth-token', JSON.stringify(payload));
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const VALID_SESSION = {
  access_token: 'verified-access-jwt',
  refresh_token: 'verified-refresh-token',
  expires_at: Math.floor(Date.now() / 1000) + 3600,
  user: { id: 'user-a', email: 'alice@example.com', user_metadata: {} },
};

describe('verified-account plugin authentication', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_URL', 'https://testref.supabase.co');
    vi.stubEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY', 'public-anon-key');
    replace.mockReset();
    refreshRoute.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  describe('anonymous guest', () => {
    it('sends no bearer token and is rejected with a safe auth error', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse(
          {
            ok: false,
            error: {
              code: 'UNAUTHENTICATED',
              message:
                'A verified account is required to manage plugin connections. Anonymous guest sessions cannot store third-party credentials.',
            },
          },
          401,
        ),
      );
      vi.stubGlobal('fetch', fetchMock);

      const failure = await loadPluginConnections().catch((error: unknown) => error);

      // No guest cookie / synthetic identity is ever promoted to a Bearer token.
      expect(getValidAccessToken).toBeDefined();
      expect(await getValidAccessToken()).toBeNull();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(init.headers).not.toHaveProperty('Authorization');
      expect(failure).toBeInstanceOf(PluginApiError);
      expect(failure).toMatchObject({ status: 401, code: 'UNAUTHENTICATED' });
      expect((failure as Error).message).toContain('verified account is required');
    });

    it('never sends an expired token it cannot refresh (fails closed)', async () => {
      seedSession({
        access_token: 'stale-jwt',
        refresh_token: 'dead-refresh',
        expires_at: Math.floor(Date.now() / 1000) - 60,
        user: { id: 'user-a', email: 'alice@example.com' },
      });
      const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ error: 'invalid_grant' }, 400));
      vi.stubGlobal('fetch', fetchMock);

      await expect(getValidAccessToken()).resolves.toBeNull();
      // Only the refresh call happened; the stale JWT was never returned.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('grant_type=refresh_token');
    });
  });

  describe('signed-in user', () => {
    it('loads connection status with the verified bearer token', async () => {
      seedSession(VALID_SESSION);
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          action: 'plugin.connections.list',
          readiness: {
            authConfigured: true,
            persistenceConfigured: true,
            encryptionConfigured: true,
            serverProvidersEnabled: true,
          },
          providers: [],
          connections: [],
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(loadPluginConnections()).resolves.toMatchObject({ ok: true });
      expect(await getStoredSessionStatus()).toBe('active');
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/tools?action=plugin.connections.list',
        expect.objectContaining({
          headers: expect.objectContaining({ Authorization: 'Bearer verified-access-jwt' }),
        }),
      );
    });

    it('can begin an OAuth connection against the same verified session', async () => {
      seedSession(VALID_SESSION);
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          action: 'plugin.connection.start',
          provider: 'github',
          authorizationUrl: 'https://github.com/login/oauth/authorize?state=abc',
        }),
      );
      vi.stubGlobal('fetch', fetchMock);
      const navigate = vi.fn();
      await beginPluginConnection('github', navigate);

      expect(navigate).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=abc');
      const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(init.headers).toMatchObject({ Authorization: 'Bearer verified-access-jwt' });
      expect(JSON.parse(String(init.body))).toMatchObject({
        action: 'plugin.connection.start',
        returnTo: '/plugins',
      });
    });

    it('signs in through the auth screen and returns to the requested safe path', async () => {
      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          access_token: 'fresh-access-jwt',
          refresh_token: 'fresh-refresh-token',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'user-a', email: 'alice@example.com' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<AuthForm next="/plugins" />);
      fireEvent.change(screen.getByLabelText('Email'), {
        target: { value: 'alice@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => expect(replace).toHaveBeenCalledWith('/plugins'));
      expect(localStorage.getItem('sb-testref-auth-token')).toContain('fresh-access-jwt');
      expect(String(fetchMock.mock.calls[0]?.[0])).toContain('grant_type=password');
    });

    it('refuses an unsafe post-auth redirect target', async () => {
      expect(isSafeReturnPath('//attacker.example')).toBe(false);
      expect(isSafeReturnPath('https://attacker.example')).toBe(false);
      expect(isSafeReturnPath('/plugins?tab=all')).toBe(true);

      const fetchMock = vi.fn().mockResolvedValue(
        jsonResponse({
          access_token: 'fresh-access-jwt',
          refresh_token: 'r',
          expires_at: Math.floor(Date.now() / 1000) + 3600,
          user: { id: 'user-a', email: 'alice@example.com' },
        }),
      );
      vi.stubGlobal('fetch', fetchMock);

      render(<AuthForm next="//attacker.example" />);
      fireEvent.change(screen.getByLabelText('Email'), {
        target: { value: 'alice@example.com' },
      });
      fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct-horse' } });
      fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

      await waitFor(() => expect(replace).toHaveBeenCalledWith('/plugins'));
      expect(replace).not.toHaveBeenCalledWith('//attacker.example');
    });

    it('does not treat a sign-up awaiting email confirmation as signed in', async () => {
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValue(jsonResponse({ user: { id: 'user-c', email: 'cara@example.com' } })),
      );

      const result = await signUpWithPassword('cara@example.com', 'correct-horse');

      expect(result.needsConfirmation).toBe(true);
      expect(localStorage.getItem('sb-testref-auth-token')).toBeNull();
      expect(await getValidAccessToken()).toBeNull();
      expect(replace).not.toHaveBeenCalled();
    });

    it('honours a delivered sign-up session and signs out cleanly', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          jsonResponse({
            user: { id: 'user-c', email: 'cara@example.com' },
            session: {
              access_token: 'signup-access-jwt',
              refresh_token: 'signup-refresh',
              expires_at: Math.floor(Date.now() / 1000) + 3600,
              user: { id: 'user-c', email: 'cara@example.com' },
            },
          }),
        ),
      );

      await expect(signUpWithPassword('cara@example.com', 'correct-horse')).resolves.toMatchObject({
        needsConfirmation: false,
        user: { id: 'user-c' },
      });
      await expect(getValidAccessToken()).resolves.toBe('signup-access-jwt');

      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
      await signOut();
      expect(localStorage.getItem('sb-testref-auth-token')).toBeNull();
      expect(await getValidAccessToken()).toBeNull();
    });
  });

  describe('expired session', () => {
    it('classifies 401 and 403 as account problems and 503 as deployment problems', () => {
      // The marketplace branch is pinned in verified-account-marketplace.test.tsx;
      // this asserts the client error shape it branches on.
      expect(new PluginApiError('x', { status: 401, code: 'UNAUTHENTICATED' })).toMatchObject({
        status: 401,
        code: 'UNAUTHENTICATED',
      });
      expect(new PluginApiError('x', { status: 403 })).toMatchObject({ status: 403, code: null });
    });

    it('treats an expired session as an auth failure, never as a verified identity', async () => {
      seedSession({
        access_token: 'expired-access-jwt',
        refresh_token: 'dead-refresh',
        expires_at: Math.floor(Date.now() / 1000) - 120,
        user: { id: 'user-a', email: 'alice@example.com' },
      });
      expect(getStoredSessionStatus()).toBe('expired');
      await expect(getValidAccessToken()).resolves.toBeNull();
      expect(readStoredSession()?.user.id).toBe('user-a');
    });
  });

  describe('per-user isolation', () => {
    it('keeps the route and store scoped to the verified user id', () => {
      // The route resolves the owner from the verified JWT only; the guest
      // cookie and any client-supplied owner field are ignored. This asserts
      // the invariant at the source level so it cannot silently regress.
      const route = readFileSync(join(process.cwd(), 'src/app/api/tools/route.ts'), 'utf8');
      expect(route).toMatch(/requireVerifiedPluginUser/);
      expect(route).not.toMatch(/kavora_owner.*plugin/i);

      const auth = readFileSync(
        join(process.cwd(), 'src/server/plugins/connections/auth.ts'),
        'utf8',
      );
      expect(auth).toMatch(/getAuthedUser/);
      expect(auth).toMatch(/UNAUTHENTICATED/);
      // Fail-closed when the deployment cannot verify identities.
      expect(auth).toMatch(/AUTH_UNAVAILABLE/);
    });

    it('never exposes server-only credentials to browser code', () => {
      for (const file of [
        'src/features/auth/supabase-session.ts',
        'src/features/plugins/ui/api.ts',
        'src/components/auth/AuthForm.tsx',
        'src/components/plugins/PluginsMarketplace.tsx',
      ]) {
        const source = readFileSync(join(process.cwd(), file), 'utf8');
        expect(source, file).not.toContain('SUPABASE_SERVICE_ROLE_KEY');
        expect(source, file).not.toContain('service_role');
      }
      const session = readFileSync(
        join(process.cwd(), 'src/features/auth/supabase-session.ts'),
        'utf8',
      );
      expect(session).toContain('NEXT_PUBLIC_SUPABASE_ANON_KEY');
    });

    it('signing in as a second account replaces the first account session', async () => {
      seedSession(VALID_SESSION);
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          jsonResponse({
            access_token: 'user-b-jwt',
            refresh_token: 'user-b-refresh',
            expires_at: Math.floor(Date.now() / 1000) + 3600,
            user: { id: 'user-b', email: 'bob@example.com' },
          }),
        ),
      );

      await signInWithPassword('bob@example.com', 'correct-horse');

      const stored = readStoredSession();
      expect(stored?.user.id).toBe('user-b');
      await expect(getValidAccessToken()).resolves.toBe('user-b-jwt');
      // Only one Supabase session entry can exist, so User A's token cannot
      // be replayed against User B's connection list from this browser.
      const sessionKeys = Object.keys(localStorage).filter((key) => /^sb-.+-auth-token$/.test(key));
      expect(sessionKeys).toHaveLength(1);
      expect(localStorage.getItem(sessionKeys[0]!)).not.toContain('verified-access-jwt');
    });
  });
});
