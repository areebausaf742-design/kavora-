/**
 * Contract tests. These guard the frozen surface itself: identifiers, the
 * frontend DTO never containing credentials, risk→approval mapping and the
 * lifecycle/error vocabularies staying closed unions.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  APPROVAL_GRANTOR,
  CONNECTION_STATES,
  EXECUTION_STATES,
  PLUGIN_CONTRACT_VERSION,
  PLUGIN_ERROR_CODES,
  PROVIDER_IDS,
  TOOL_RISK_CLASSES,
  TERMINAL_EXECUTION_STATES,
  USABLE_CONNECTION_STATES,
  riskRequiresApproval,
} from '@/features/plugins/contracts';

const SRC = path.resolve(process.cwd(), 'src');

describe('shared contract surface', () => {
  it('is versioned and exposes the documented provider set', () => {
    expect(PLUGIN_CONTRACT_VERSION).toBe(1);
    expect([...PROVIDER_IDS]).toEqual([
      'github',
      'supabase',
      'linear',
      'notion',
      'vercel',
      'figma',
      'slack',
      'generic-mcp',
    ]);
  });

  it('treats every risk class except read as approval-gated', () => {
    expect(TOOL_RISK_CLASSES.map((risk) => [risk, riskRequiresApproval(risk)])).toEqual([
      ['read', false],
      ['write', true],
      ['destructive', true],
    ]);
  });

  it('only allows connected connections to authorize calls', () => {
    expect(CONNECTION_STATES.filter((state) => USABLE_CONNECTION_STATES.has(state))).toEqual([
      'connected',
    ]);
  });

  it('marks exactly the terminal lifecycle states', () => {
    expect([...TERMINAL_EXECUTION_STATES].sort()).toEqual([
      'cancelled',
      'completed',
      'failed',
      'partially-completed',
    ]);
    expect(EXECUTION_STATES).toContain('awaiting-approval');
  });

  it('accepts exactly one approval principal', () => {
    expect(APPROVAL_GRANTOR).toBe('user');
  });

  it('keeps the error vocabulary free of credential-shaped names', () => {
    for (const code of PLUGIN_ERROR_CODES) {
      expect(code).toMatch(/^[A-Z][A-Z0-9_]*$/);
      expect(code).not.toMatch(/TOKEN|SECRET|PASSWORD|CREDENTIAL/);
    }
  });

  it('frontend contracts import no server module and reference no secret', () => {
    const source = readFileSync(path.join(SRC, 'features/plugins/contracts.ts'), 'utf8');
    expect(source).not.toMatch(/from 'node:/);
    expect(source).not.toMatch(/@\/server/);
    expect(source).not.toMatch(/process\.env/);
    // The public connection DTO must not have a token-ish field.
    const dtoBlock = source.slice(
      source.indexOf('interface PluginConnectionDto'),
      source.indexOf('interface PluginConnectionSummary'),
    );
    expect(dtoBlock).not.toMatch(/token|secret|accessToken|refresh/i);
  });

  it('server contracts do not import Next.js request APIs', () => {
    const source = readFileSync(path.join(SRC, 'server/plugins/contracts.ts'), 'utf8');
    expect(source).not.toMatch(/next\/server|next\/headers/);
  });
});
