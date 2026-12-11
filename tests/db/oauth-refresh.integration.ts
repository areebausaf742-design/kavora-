import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPluginConnectionService } from '@/server/plugins/connections/service';
import { PostgrestPluginConnectionStore } from '@/server/plugins/connections/store';
import {
  fullProviderTestEnv,
  makeTestEncryptionKeyHex,
  TEST_ORIGIN,
} from '../plugins-connections/helpers';
import { applyMigration, createTestDatabase, migrationFiles } from './database';
import { sqlPostgrestBridge } from './postgrest-bridge';

let db: Awaited<ReturnType<typeof createTestDatabase>>;
beforeAll(async () => {
  db = await createTestDatabase();
  for (const file of await migrationFiles()) await applyMigration(db.pool, file);
});
afterAll(async () => {
  await db?.dispose();
});
afterEach(() => vi.restoreAllMocks());
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });

async function connectedFixture() {
  const owner = randomUUID();
  await db.pool.query('insert into auth.users(id) values ($1)', [owner]);
  let now = Date.now();
  const env = fullProviderTestEnv(makeTestEncryptionKeyHex());
  const bridge = sqlPostgrestBridge(db, env.NEXT_PUBLIC_SUPABASE_URL);
  const store = new PostgrestPluginConnectionStore({ env, fetchImpl: bridge });
  let refresh: () => Promise<Response> = async () =>
    json({
      access_token: 'refreshed-test-access',
      refresh_token: 'rotated-test-refresh',
      expires_in: 3600,
    });
  let identity: () => Promise<Response> = async () =>
    json({ sub: 'fixture-account', preferred_username: 'fixture' });
  const providerFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === 'https://api.vercel.com/login/oauth/token') {
      if (String(init?.body).includes('grant_type=refresh_token')) return refresh();
      return json({
        access_token: 'initial-test-access',
        refresh_token: 'initial-test-refresh',
        token_type: 'Bearer',
        expires_in: 3600,
        scope: 'openid profile email offline_access',
      });
    }
    if (url === 'https://api.vercel.com/login/oauth/userinfo') return identity();
    throw new Error('Unexpected provider request');
  };
  const createService = () =>
    createPluginConnectionService({ env, store, fetchImpl: providerFetch, now: () => now });
  const service = createService();
  const started = await service.startConnection(
    owner,
    { action: 'plugin.connection.start', provider: 'vercel' },
    new Request(`${TEST_ORIGIN}/api/tools`, { method: 'POST', headers: { origin: TEST_ORIGIN } }),
  );
  const state = new URL(started.payload.authorizationUrl).searchParams.get('state');
  await service.handleCallback(
    new Request(`${started.payload.redirectUri}&code=valid&state=${state}`, {
      headers: { cookie: `kavora_plugin_oauth=${started.browserBindingToken}` },
    }),
  );
  now += 3_700_000;
  return {
    owner,
    store,
    service,
    createService,
    setIdentity(fn: typeof identity) {
      identity = fn;
    },
    useUnexpiredToken() {
      now = Date.now();
    },
    setRefresh(fn: typeof refresh) {
      refresh = fn;
    },
  };
}

describe('OAuth lifecycle through production service/store + actual PostgreSQL RPCs', () => {
  it('resolves simultaneous refresh/CAS conflicts to one committed encrypted token version', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); // Expected SQLSTATE 40001 diagnostics.
    const fixture = await connectedFixture();
    let arriving = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    fixture.setRefresh(async () => {
      const index = ++arriving;
      if (arriving === 12) release();
      await barrier;
      return json({
        access_token: `new-test-access-${index}`,
        refresh_token: `new-test-refresh-${index}`,
        expires_in: 3600,
      });
    });
    const credentials = await Promise.all(
      Array.from({ length: 12 }, () =>
        fixture
          .createService()
          .getUsableProviderCredential({ ownerId: fixture.owner, provider: 'vercel' }),
      ),
    );
    expect(new Set(credentials.map((credential) => credential.accessToken)).size).toBe(1);
    const row = await fixture.store.getConnection(fixture.owner, 'vercel');
    expect(row?.tokenVersion).toBe(2);
    expect(row?.status).toBe('connected');
    expect(row?.accessTokenEncrypted).toMatch(/^v1:/);
    expect(row?.accessTokenEncrypted).not.toContain('new-test-access');
    const events = await db.pool.query(
      "select count(*)::int as n from public.kavora_plugin_connection_events where owner_id=$1 and event_type='refreshed'",
      [fixture.owner],
    );
    expect(events.rows[0].n).toBe(1);
    const publicState = await fixture.service.listConnections(fixture.owner);
    expect(JSON.stringify(publicState)).not.toContain('test-access');
    expect(JSON.stringify(publicState)).not.toContain('test-refresh');
    expect(JSON.stringify(publicState)).not.toContain('v1:');
  });

  it('does not erase a winning refresh when a stale concurrent provider response reports invalid_grant', async () => {
    const fixture = await connectedFixture();
    let committed!: () => void;
    const winnerCommitted = new Promise<void>((resolve) => {
      committed = resolve;
    });
    const rotate = fixture.store.rotateTokens.bind(fixture.store);
    vi.spyOn(fixture.store, 'rotateTokens').mockImplementation(async (...args) => {
      const result = await rotate(...args);
      if (result.status === 'updated') committed();
      return result;
    });
    let arriving = 0;
    let release!: () => void;
    const barrier = new Promise<void>((resolve) => {
      release = resolve;
    });
    fixture.setRefresh(async () => {
      const index = ++arriving;
      if (arriving === 2) release();
      await barrier;
      if (index === 1)
        return json({
          access_token: 'winning-test-access',
          refresh_token: 'winning-test-refresh',
          expires_in: 3600,
        });
      await winnerCommitted;
      return json({ error: 'invalid_grant' }, 400);
    });
    const outcomes = await Promise.allSettled(
      [fixture.service, fixture.createService()].map((service) =>
        service.getUsableProviderCredential({ ownerId: fixture.owner, provider: 'vercel' }),
      ),
    );
    expect(
      outcomes.map((result) =>
        result.status === 'fulfilled'
          ? 'fulfilled'
          : { code: result.reason.code, message: result.reason.message },
      ),
    ).toEqual(['fulfilled', 'fulfilled']);
    const row = await fixture.store.getConnection(fixture.owner, 'vercel');
    expect(row?.status).toBe('connected');
    expect(row?.tokenVersion).toBe(2);
    expect(row?.accessTokenEncrypted).toBeTruthy();
    expect(row?.refreshTokenEncrypted).toBeTruthy();
  });

  it('does not let a late verification 401 erase a newer refreshed credential', async () => {
    const fixture = await connectedFixture();
    fixture.useUnexpiredToken();
    let received!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      received = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fixture.setIdentity(async () => {
      received();
      await barrier;
      return json({ error: 'unauthorized' }, 401);
    });
    const status = fixture.service.getConnectionStatus(fixture.owner, {
      action: 'plugin.connection.status',
      provider: 'vercel',
      verifyUpstream: true,
    });
    await started;
    await fixture.createService().refreshConnection(fixture.owner, {
      action: 'plugin.connection.refresh',
      provider: 'vercel',
    });
    finish();
    expect(await status).toMatchObject({ connected: true, status: 'connected' });
    const row = await fixture.store.getConnection(fixture.owner, 'vercel');
    expect(row?.tokenVersion).toBe(2);
    expect(row?.accessTokenEncrypted).toBeTruthy();
  });

  it('does not let a stale successful verification resurrect a revoked connection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const fixture = await connectedFixture();
    fixture.useUnexpiredToken();
    let received!: () => void;
    let finish!: () => void;
    const started = new Promise<void>((resolve) => {
      received = resolve;
    });
    const barrier = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fixture.setIdentity(async () => {
      received();
      await barrier;
      return json({ sub: 'fixture-account' });
    });
    const status = fixture.service.getConnectionStatus(fixture.owner, {
      action: 'plugin.connection.status',
      provider: 'vercel',
      verifyUpstream: true,
    });
    await started;
    const before = await fixture.store.getConnection(fixture.owner, 'vercel');
    await fixture.store.transitionStatus({
      connectionId: before!.id,
      ownerId: fixture.owner,
      provider: 'vercel',
      status: 'revoked',
      errorCode: 'CONNECTION_REVOKED',
      clearTokens: true,
      eventType: 'revoked',
    });
    finish();
    expect(await status).toMatchObject({ connected: false, status: 'revoked' });
    expect((await fixture.store.getConnection(fixture.owner, 'vercel'))?.tokenVersion).toBe(2);
  });
});
