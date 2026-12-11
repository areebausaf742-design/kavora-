// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH =
  'supabase/migrations/20261208120001_security_performance_audit_hardening.sql';

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('security & performance audit hardening migration', () => {
  const rawSql = readFileSync(join(process.cwd(), MIGRATION_PATH), 'utf8');
  const sql = stripSqlComments(rawSql);

  it('adds a B-tree index on kavora_plugin_connection_events(connection_id)', () => {
    expect(sql).toMatch(
      /create\s+index\s+if\s+not\s+exists\s+kavora_plugin_connection_events_connection_id_idx\s+on\s+public\.kavora_plugin_connection_events\s*\(\s*connection_id\s*\)/i,
    );
  });

  it('scopes every user_settings policy strictly to auth.uid() = user_id', () => {
    const policies = [
      'user_settings_select_own',
      'user_settings_insert_own',
      'user_settings_update_own',
      'user_settings_delete_own',
    ] as const;
    for (const policy of policies) {
      // SQL is whitespace-normalized, so exact substring checks are stable.
      expect(sql, `${policy} defined`).toContain(`create policy ${policy} on public.user_settings`);
    }
    // No policy expression may reference the text owner_id column anymore.
    const policyBlock =
      sql
        .match(
          /create\s+policy\s+user_settings_\w+\s+on\s+public\.user_settings[\s\S]*?(?=create\s+policy|drop\s+policy|do\s+\$\$|commit;|$)/gi,
        )
        ?.join(' ') ?? '';
    expect(policyBlock).not.toMatch(/owner_id/i);
    expect(policyBlock).toMatch(/auth\.uid\(\)\)\s*=\s*user_id/i);
  });

  it('drops the dual-ownership policies before recreating them', () => {
    for (const policy of [
      'user_settings_select_own',
      'user_settings_insert_own',
      'user_settings_update_own',
      'user_settings_delete_own',
    ]) {
      expect(sql, `${policy} dropped`).toContain(
        `drop policy if exists ${policy} on public.user_settings;`,
      );
    }
  });

  it('retains orphaned settings and defers FK validation for operator review', () => {
    expect(sql).not.toMatch(/delete\s+from\s+public\.user_settings/i);
    expect(sql).toMatch(/select count\(\*\) into v_orphans/i);
    expect(sql).toMatch(/on delete cascade not valid/i);
    expect(sql).toMatch(/not\s+exists\s*\(\s*select\s+1\s+from\s+auth\.users/i);
    expect(sql).toMatch(
      /add\s+constraint\s+user_settings_user_id_fkey\s+foreign\s+key\s*\(\s*user_id\s*\)\s+references\s+auth\.users\s*\(\s*id\s*\)\s+on\s+delete\s+cascade/i,
    );
    // Guarded so the migration is a no-op where Supabase Auth is absent.
    expect(sql).toMatch(/to_regclass\('auth\.users'\)\s+is\s+not\s+null/i);
  });

  it('schedules automatic OAuth state cleanup via pg_cron', () => {
    expect(sql).toMatch(/kavora_purge_expired_plugin_oauth_states/i);
    expect(sql).toMatch(/cron\.schedule\s*\(/i);
    expect(sql).toMatch(/kavora-purge-expired-plugin-oauth-states/i);
    // Guarded so Postgres without pg_cron still applies the migration.
    expect(sql).toMatch(/pg_available_extensions\s+where\s+name\s*=\s*'pg_cron'/i);
  });

  it('keeps the purge function service_role-only with bounded timeouts', () => {
    expect(sql).toMatch(
      /revoke\s+all\s+on\s+function\s+public\.kavora_purge_expired_plugin_oauth_states\s*\(\s*interval\s*\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*;/i,
    );
    expect(sql).toMatch(
      /grant\s+execute\s+on\s+function\s+public\.kavora_purge_expired_plugin_oauth_states\s*\(\s*interval\s*\)\s+to\s+service_role\s*;/i,
    );
    expect(sql).toMatch(/statement_timeout/i);
    expect(sql).toMatch(/lock_timeout/i);
  });
});
