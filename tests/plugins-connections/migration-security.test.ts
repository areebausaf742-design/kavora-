// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATION_PATH = 'supabase/migrations/20261206120000_plugin_connections.sql';

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\r\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

describe('plugin connections Supabase migration security posture', () => {
  const rawSql = readFileSync(join(process.cwd(), MIGRATION_PATH), 'utf8');
  const sql = stripSqlComments(rawSql);

  const tables = [
    'kavora_plugin_connections',
    'kavora_plugin_oauth_states',
    'kavora_plugin_connection_events',
  ] as const;

  it('enables and FORCES Row Level Security on every plugin table', () => {
    for (const table of tables) {
      expect(sql, `${table} enable RLS`).toMatch(
        new RegExp(`alter\\s+table\\s+public\\.${table}\\s+enable\\s+row\\s+level\\s+security\\s*;`, 'i'),
      );
      expect(sql, `${table} force RLS`).toMatch(
        new RegExp(`alter\\s+table\\s+public\\.${table}\\s+force\\s+row\\s+level\\s+security\\s*;`, 'i'),
      );
    }
  });

  it('revokes all table privileges from PUBLIC, anon, and authenticated and never grants them back', () => {
    for (const table of tables) {
      const revoke = sql.match(
        new RegExp(`revoke\\s+all\\s+on\\s+table\\s+public\\.${table}\\s+from\\s+([^;]+);`, 'i'),
      );
      expect(revoke, `${table} revoke`).not.toBeNull();
      const roles = revoke![1]!.split(',').map((r) => r.trim().toLowerCase());
      expect(roles).toEqual(expect.arrayContaining(['public', 'anon', 'authenticated']));

      expect(sql, `${table} no public/anon/auth grants`).not.toMatch(
        new RegExp(
          `grant\\s+[^;]+on\\s+(?:table\\s+)?public\\.${table}\\s+to\\s+[^;]*\\b(?:public|anon|authenticated)\\b`,
          'i',
        ),
      );
    }
  });

  it('defines explicit service_role-only RLS policies and minimal column/table grants', () => {
    for (const table of tables) {
      expect(sql, `${table} policy`).toMatch(
        new RegExp(`create\\s+policy\\s+${table}_service_role_only\\s+on\\s+public\\.${table}[\\s\\S]*?to\\s+service_role\\b`, 'i'),
      );
    }
    // Audit events table is append-only (no UPDATE grant)
    const eventGrant = sql.match(
      /grant\s+([^;]+)\s+on\s+table\s+public\.kavora_plugin_connection_events\s+to\s+service_role\s*;/i,
    );
    expect(eventGrant).not.toBeNull();
    expect(eventGrant![1]!.toLowerCase()).not.toContain('update');
  });

  it('enforces uuid owner_id, encrypted v1: envelope constraints, unique (owner_id, provider), and safe deletion cascade', () => {
    expect(sql).toMatch(/owner_id\s+uuid\s+not\s+null/i);
    expect(sql).toMatch(/access_token_encrypted\s+like\s+'v1:%'/i);
    expect(sql).toMatch(/refresh_token_encrypted\s+like\s+'v1:%'/i);
    expect(sql).toMatch(/code_verifier_encrypted\s+like\s+'v1:%'/i);
    expect(sql).toMatch(
      /create\s+unique\s+index\s+if\s+not\s+exists\s+kavora_plugin_connections_owner_provider_uidx\s+on\s+public\.kavora_plugin_connections\s*\(\s*owner_id\s*,\s*provider\s*\)/i,
    );
    expect(sql).toMatch(/references\s+auth\.users\s*\(\s*id\s*\)\s+on\s+delete\s+cascade/i);
  });

  it('uses atomic, security-invoker, search_path-pinned, timeout-bounded RPCs restricted to service_role', () => {
    const rpcs = [
      'kavora_create_plugin_oauth_state',
      'kavora_consume_plugin_oauth_state',
      'kavora_upsert_plugin_connection',
      'kavora_rotate_plugin_tokens',
      'kavora_transition_plugin_connection_status',
      'kavora_delete_plugin_connection',
      'kavora_purge_expired_plugin_oauth_states',
    ];
    for (const rpc of rpcs) {
      expect(sql, `${rpc} defined`).toMatch(
        new RegExp(`create\\s+or\\s+replace\\s+function\\s+public\\.${rpc}\\s*\\(`, 'i'),
      );
      expect(sql, `${rpc} revoked from public/anon/auth`).toMatch(
        new RegExp(
          `revoke\\s+all\\s+on\\s+function\\s+public\\.${rpc}\\s*\\([^)]*\\)\\s+from\\s+public\\s*,\\s*anon\\s*,\\s*authenticated\\s*;`,
          'i',
        ),
      );
      expect(sql, `${rpc} granted to service_role`).toMatch(
        new RegExp(
          `grant\\s+execute\\s+on\\s+function\\s+public\\.${rpc}\\s*\\([^)]*\\)\\s+to\\s+service_role\\s*;`,
          'i',
        ),
      );
    }
    expect(sql).not.toMatch(/\bsecurity\s+definer\b/i);
    expect(sql).toMatch(/\bfor\s+update\b/i);
    expect(sql).toMatch(/set\s+search_path\s*=\s*pg_catalog\s*,\s*public/i);
    expect(sql).toMatch(/statement_timeout/i);
    expect(sql).toMatch(/lock_timeout/i);
    expect(sql).toMatch(/errcode\s*=\s*'40001'/i);
  });

  it('is strictly additive and does not drop or alter existing tables', () => {
    expect(sql).not.toMatch(/\bdrop\s+table\b/i);
    expect(sql).not.toMatch(/\balter\s+table\s+public\.kavora_integration_connections\b/i);
    expect(sql).not.toMatch(/\balter\s+table\s+public\.kavora_threads\b/i);
  });
});
