// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { disposableClusterUrl } from './db/database';

describe('disposable database admission guard (no database connection)', () => {
  it.each([
    '',
    'https://localhost/kavora_test',
    'postgresql://db.example.com/kavora_test',
    'postgresql://127.0.0.1/production',
    'postgresql://localhost/postgres',
    'postgresql://localhost/kavora_test?host=production.example.com',
    'postgresql://localhost/kavora_test?dbname=production',
    'postgresql://localhost/kavora_test#fragment',
  ])('rejects unsafe/ambiguous connection strings', (url) => {
    expect(() => disposableClusterUrl(url)).toThrow();
  });
  it.each(['localhost', '127.0.0.1', '[::1]'])(
    'accepts an explicitly named dedicated loopback cluster (%s)',
    (host) => {
      expect(
        disposableClusterUrl(`postgresql://test:test@${host}:55432/kavora_test_ci`).pathname,
      ).toBe('/kavora_test_ci');
    },
  );
});
