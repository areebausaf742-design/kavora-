// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(path, 'utf8');
const scripts = JSON.parse(read('package.json')).scripts as Record<string, string>;

describe('audit remediation developer entry points', () => {
  it('exposes focused tests without silently including or skipping the opt-in database suite', () => {
    expect(scripts['test:db']).toBe('vitest run --config vitest.db.config.ts');
    expect(scripts['test:oauth']).toContain('tests/plugins-connections');
    expect(scripts['test:mcp']).toContain('tests/plugins-runtime/mcp-network.test.ts');
    expect(scripts['test:runtime']).toContain('tests/plugins-runtime');
    expect(scripts['validate:env']).toContain('scripts/validate-env.mts');
    expect(scripts['test:e2e']).toContain('test:pro-think:e2e');
    expect(read('vitest.db.config.ts')).toContain('tests/db/**/*.integration.ts');
    expect(read('vitest.config.ts')).not.toContain('tests/db/**/*.integration.ts');
  });

  it('runs the actual PostgreSQL suite in CI on its own dedicated, non-production service', () => {
    const workflow = read('.github/workflows/ci.yml');
    expect(workflow).toContain('image: postgres:17');
    expect(workflow).toContain('POSTGRES_DB: kavora_test');
    expect(workflow).toContain('TEST_DATABASE_URL:');
    expect(workflow).toContain('run: npm run test:db');
    expect(workflow).toContain('run: npm run validate:env');
  });

  it('links the operational/test architecture from the primary contributor entry points', () => {
    for (const file of ['docs/TESTING.md', 'docs/PRODUCTION_RUNBOOK.md'])
      expect(existsSync(file), file).toBe(true);
    expect(read('README.md')).toContain('docs/TESTING.md');
    expect(read('README.md')).toContain('docs/PRODUCTION_RUNBOOK.md');
    expect(read('AGENTS.md')).toContain('docs/TESTING.md');
    expect(read('docs/ARCHITECTURE.md')).toContain('providerConfig.apiKey');
    expect(read('docs/ARCHITECTURE.md')).toContain('flowchart');
  });
});
