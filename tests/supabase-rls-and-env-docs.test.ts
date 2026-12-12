import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const projectRoot = process.cwd();

function readRepoFile(relativePath: string): string {
  return readFileSync(join(projectRoot, relativePath), 'utf8');
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/--[^\r\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const REQUIRED_ENV_VARS = [
  'KAVORA_OWNER_SECRET',
  'NEXT_PUBLIC_SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'UPSTASH_REDIS_REST_URL',
  'UPSTASH_REDIS_REST_TOKEN',
  'KAVORA_MEMORY_SERVER_SYNC',
  'NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC',
  'KAVORA_SERVER_PROVIDERS',
  'TAVILY_SEARCH_API_KEY',
] as const;

const FORBIDDEN_PUBLIC_SECRETS = [
  'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
  'NEXT_PUBLIC_KAVORA_OWNER_SECRET',
  'NEXT_PUBLIC_UPSTASH_REDIS_REST_TOKEN',
  'NEXT_PUBLIC_TAVILY_SEARCH_API_KEY',
  'NEXT_PUBLIC_TAVILY_API_KEY',
  'NEXT_PUBLIC_OPENAI_API_KEY',
  'NEXT_PUBLIC_ANTHROPIC_API_KEY',
  'NEXT_PUBLIC_GEMINI_API_KEY',
  'NEXT_PUBLIC_GROQ_API_KEY',
  'NEXT_PUBLIC_OPENROUTER_API_KEY',
] as const;

describe('Audit Findings #7, #8, and #9: Supabase RLS migrations and production env docs', () => {
  describe('Finding #7: RAG & Thread Supabase migrations enforce RLS and least-privilege grants', () => {
    const ragRlsSqlRaw = readRepoFile('supabase/migrations/20261129000100_rag_rls_and_grants.sql');
    const ragRlsSql = stripSqlComments(ragRlsSqlRaw);
    const threadsSqlRaw = readRepoFile(
      'supabase/migrations/20261128000000_kavora_threads_storage.sql',
    );
    const threadsSql = stripSqlComments(threadsSqlRaw);

    it('explicitly enables and forces Row Level Security on public.kavora_rag_documents', () => {
      expect(ragRlsSql).toMatch(
        /alter\s+table\s+(?:if\s+exists\s+)?public\.kavora_rag_documents\s+enable\s+row\s+level\s+security\s*;/i,
      );
      expect(ragRlsSql).toMatch(
        /alter\s+table\s+(?:if\s+exists\s+)?public\.kavora_rag_documents\s+force\s+row\s+level\s+security\s*;/i,
      );
    });

    it('revokes all direct table access from PUBLIC, anon, and authenticated on public.kavora_rag_documents', () => {
      const revokeMatch = ragRlsSql.match(
        /revoke\s+all\s+(?:privileges\s+)?on\s+table\s+public\.kavora_rag_documents\s+from\s+([^;]+);/i,
      );
      expect(revokeMatch).not.toBeNull();
      const revokedRoles = revokeMatch![1].split(',').map((role) => role.trim().toLowerCase());
      expect(revokedRoles).toEqual(expect.arrayContaining(['public', 'anon', 'authenticated']));

      // Ensure anon/authenticated are never granted access anywhere in the migration.
      expect(ragRlsSql).not.toMatch(
        /grant\s+[^;]+on\s+(?:table\s+)?public\.kavora_rag_documents\s+to\s+[^;]*\b(?:public|anon|authenticated)\b/i,
      );
    });

    it('grants table privileges to service_role and restricts the RLS policy strictly to service_role', () => {
      expect(ragRlsSql).toMatch(
        /grant\s+all\s+(?:privileges\s+)?on\s+table\s+public\.kavora_rag_documents\s+to\s+[^;]*\bservice_role\b[^;]*;/i,
      );
      expect(ragRlsSql).toMatch(
        /drop\s+policy\s+if\s+exists\s+kavora_rag_documents_service_role_only\s+on\s+public\.kavora_rag_documents\s*;/i,
      );
      expect(ragRlsSql).toMatch(
        /create\s+policy\s+kavora_rag_documents_service_role_only\s+on\s+public\.kavora_rag_documents[\s\S]*?\bfor\s+all\s+to\s+service_role\b[\s\S]*?\bwith\s+check\s*\(\s*owner_id\s+is\s+not\s+null\s+and\s+length\s*\(\s*btrim\s*\(\s*owner_id\s*\)\s*\)\s*>\s*0\s*\)\s*;/i,
      );
    });

    it('adds an idempotent NOT VALID check constraint requiring non-empty owner_id for future writes', () => {
      expect(ragRlsSql).toMatch(/pg_constraint/i);
      expect(ragRlsSql).toMatch(/kavora_rag_documents_owner_id_required_chk/i);
      expect(ragRlsSql).toMatch(
        /add\s+constraint\s+kavora_rag_documents_owner_id_required_chk\s+check\s*\(\s*owner_id\s+is\s+not\s+null\s+and\s+length\s*\(\s*btrim\s*\(\s*owner_id\s*\)\s*\)\s*>\s*0\s*\)\s+not\s+valid\s*;/i,
      );
    });

    it('enforces RLS and revokes anon/authenticated grants across both thread and RAG migrations', () => {
      // `kavora_artifacts` still exists in the historical thread-storage
      // migration: the table is intentionally retained (no data is dropped by
      // this PR), so its RLS guarantees must stay intact.
      const threadTables = [
        'kavora_threads',
        'kavora_messages',
        'kavora_artifacts',
        'kavora_repository_versions',
      ];
      for (const table of threadTables) {
        expect(threadsSql, `${table} RLS`).toMatch(
          new RegExp(
            `alter\\s+table\\s+(?:if\\s+exists\\s+)?public\\.${table}\\s+enable\\s+row\\s+level\\s+security\\s*;`,
            'i',
          ),
        );
        const revokeMatch = threadsSql.match(
          new RegExp(
            `revoke\\s+all\\s+(?:privileges\\s+)?on\\s+table\\s+public\\.${table}\\s+from\\s+([^;]+);`,
            'i',
          ),
        );
        expect(revokeMatch, `${table} revoke`).not.toBeNull();
        const roles = revokeMatch![1].split(',').map((role) => role.trim().toLowerCase());
        expect(roles).toEqual(expect.arrayContaining(['anon', 'authenticated']));

        expect(threadsSql, `${table} service_role grant`).toMatch(
          new RegExp(
            `grant\\s+all\\s+(?:privileges\\s+)?on\\s+table\\s+public\\.${table}\\s+to\\s+[^;]*\\bservice_role\\b`,
            'i',
          ),
        );
      }

      // RPC replacement function also revokes public/anon/authenticated execute access.
      expect(threadsSql).toMatch(
        /revoke\s+all\s+on\s+function\s+public\.kavora_replace_thread_records\s*\([^)]+\)\s+from\s+public\s*,\s*anon\s*,\s*authenticated\s*;/i,
      );
    });
  });

  describe('Finding #8: .env.example and README.md document production environment variables safely', () => {
    const envExample = readRepoFile('.env.example');
    const readme = readRepoFile('README.md');

    it('defines every required production and feature environment variable in .env.example with safe defaults', () => {
      const assignedKeys = new Set(
        envExample
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.length > 0 && !line.startsWith('#'))
          .map((line) => line.split('=')[0]?.trim())
          .filter((key): key is string => Boolean(key)),
      );

      for (const variable of REQUIRED_ENV_VARS) {
        expect(assignedKeys.has(variable), `Missing ${variable} in .env.example`).toBe(true);
      }

      // Supported server LLM provider keys are also listed in .env.example.
      for (const providerKey of [
        'OPENAI_API_KEY',
        'ANTHROPIC_API_KEY',
        'GEMINI_API_KEY',
        'GROQ_API_KEY',
        'OPENROUTER_API_KEY',
      ]) {
        expect(assignedKeys.has(providerKey), `Missing ${providerKey} in .env.example`).toBe(true);
      }

      // RAG server sync switches default to disabled ("false") in .env.example.
      expect(envExample).toMatch(/^KAVORA_MEMORY_SERVER_SYNC=false$/m);
      expect(envExample).toMatch(/^NEXT_PUBLIC_KAVORA_MEMORY_SERVER_SYNC=false$/m);
    });

    it('documents all production environment variables, scopes, and failure modes in README.md', () => {
      expect(readme).toContain('## Production Environment & Deployment Security');
      expect(readme).toContain('503 PERSISTENCE_UNAVAILABLE');

      for (const variable of REQUIRED_ENV_VARS) {
        expect(readme, `Missing \`${variable}\` in README.md`).toContain(`\`${variable}\``);
      }
    });

    it('never exposes server-only secrets under NEXT_PUBLIC_* in .env.example or README.md', () => {
      for (const forbidden of FORBIDDEN_PUBLIC_SECRETS) {
        expect(envExample).not.toContain(forbidden);
        expect(readme).not.toContain(forbidden);
      }

      // Explicit security warning against NEXT_PUBLIC_ secret leakage is present in both files.
      expect(envExample).toMatch(/never\s+expose\s+via\s+`?NEXT_PUBLIC_`?/i);
      expect(readme).toMatch(
        /Never expose[\s\S]*`SUPABASE_SERVICE_ROLE_KEY`[\s\S]*`KAVORA_OWNER_SECRET`[\s\S]*`NEXT_PUBLIC_\*`/i,
      );
    });
  });

  describe('Finding #9: README.md documents live RLS verification SQL and legacy NULL-owner RAG runbook', () => {
    const readme = readRepoFile('README.md');
    const purgeOperation = stripSqlComments(
      readRepoFile('supabase/operations/purge_legacy_rag.sql'),
    );
    const purgeMigration = stripSqlComments(
      readRepoFile('supabase/migrations/20261128000200_rag_purge_legacy.sql'),
    );

    it('includes ready-to-run Supabase SQL Editor verification queries for RLS and role grants', () => {
      expect(readme).toContain('relrowsecurity');
      expect(readme).toContain('relforcerowsecurity');
      expect(readme).toContain('information_schema.role_table_grants');
      expect(readme).toMatch(
        /grantee\s+IN\s*\(\s*'PUBLIC'\s*,\s*'anon'\s*,\s*'authenticated'\s*\)/i,
      );
    });

    it('documents legacy owner_id IS NULL inspection, manual purge script, and CHECK constraint validation', () => {
      expect(purgeMigration).not.toMatch(/delete\s+from/i);
      expect(purgeOperation).toMatch(
        /delete\s+from\s+public\.kavora_rag_documents\s+where\s+owner_id\s+is\s+null\s+or/i,
      );
      expect(readme).toMatch(
        /SELECT\s+count\(\*\)\s+(?:AS\s+\w+\s+)?FROM\s+public\.kavora_rag_documents\s+WHERE\s+owner_id\s+IS\s+NULL/i,
      );
      expect(readme).toContain('supabase/operations/purge_legacy_rag.sql');
      expect(readme).toMatch(
        /ALTER\s+TABLE\s+public\.kavora_rag_documents\s+VALIDATE\s+CONSTRAINT\s+kavora_rag_documents_owner_id_required_chk\s*;/i,
      );
    });
  });
});
