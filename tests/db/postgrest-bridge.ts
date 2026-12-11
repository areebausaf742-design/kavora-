import type { createTestDatabase } from './database';

/** Test-only PostgREST wire shim. Requests still run the production store's
 * serialization/owner filters and real service_role RPCs on PostgreSQL. This
 * does NOT claim to test the external PostgREST server or Supabase Auth. */
export function sqlPostgrestBridge(
  db: Awaited<ReturnType<typeof createTestDatabase>>,
  origin: string,
): typeof fetch {
  const allowed = new Set([
    'kavora_create_plugin_oauth_state',
    'kavora_consume_plugin_oauth_state',
    'kavora_purge_expired_plugin_oauth_states',
    'kavora_upsert_plugin_connection',
    'kavora_rotate_plugin_tokens',
    'kavora_transition_plugin_connection_status',
    'kavora_transition_plugin_status_if_version',
  ]);
  const json = (value: unknown, status = 200) =>
    new Response(JSON.stringify(value), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  return async (input, init) => {
    init?.signal?.throwIfAborted();
    const url = new URL(String(input));
    if (url.origin !== origin) throw new Error('Unexpected database bridge origin');
    try {
      if (url.pathname === '/rest/v1/kavora_plugin_connections') {
        if (init?.method !== 'GET') throw new Error('Unsupported database bridge operation');
        const owner = url.searchParams.get('owner_id')?.replace(/^eq\./, '');
        const provider = url.searchParams.get('provider')?.replace(/^eq\./, '');
        const id = url.searchParams.get('id')?.replace(/^eq\./, '');
        if (!owner) throw new Error('Missing owner scope');
        const args: unknown[] = [owner];
        const filters = ['owner_id=$1'];
        if (provider) {
          args.push(provider);
          filters.push(`provider=$${args.length}`);
        }
        if (id) {
          args.push(id);
          filters.push(`id=$${args.length}`);
        }
        const result = await db.asRole(
          'service_role',
          `select * from public.kavora_plugin_connections where ${filters.join(' and ')}`,
          args,
        );
        // Apply the actual store's requested safe/ciphertext projection.
        const columns = new Set(url.searchParams.get('select')?.split(','));
        return json(
          result.rows.map((row) =>
            Object.fromEntries(Object.entries(row).filter(([key]) => columns.has(key))),
          ),
        );
      }
      const fn = url.pathname.replace('/rest/v1/rpc/', '');
      if (!allowed.has(fn) || init?.method !== 'POST')
        throw new Error('Unsupported database bridge RPC');
      const args = JSON.parse(String(init.body)) as Record<string, unknown>;
      const keys = Object.keys(args);
      if (keys.some((key) => !/^p_[a-z_]+$/.test(key)))
        throw new Error('Invalid database bridge argument');
      const result = await db.asRole(
        'service_role',
        `select public.${fn}(${keys.map((key, i) => `${key} => $${i + 1}`).join(',')}) as result`,
        Object.values(args),
      );
      return json(result.rows[0].result);
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error
          ? String(error.code)
          : 'XX000';
      return json({ code }, code === '40001' ? 409 : 400);
    }
  };
}
