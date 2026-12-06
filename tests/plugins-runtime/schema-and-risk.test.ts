/**
 * Argument validation, risk classification and untrusted-output containment.
 */
import { describe, expect, it } from 'vitest';
import { validateToolArguments, toPlainJson, jsonByteLength } from '@/server/plugins/registry/schema';
import { classifyRisk, requiresApprovalFor } from '@/server/plugins/registry/risk';
import { schema } from './fixtures';

describe('validateToolArguments', () => {
  const toolSchema = schema(
    {
      owner: { type: 'string', description: 'org', minLength: 1, maxLength: 39 },
      repo: { type: 'string', description: 'repo', pattern: '^[A-Za-z0-9_.-]+$' },
      limit: { type: 'integer', description: 'page size', minimum: 1, maximum: 100, default: 30 },
      state: { type: 'string', description: 'state', enum: ['open', 'closed'] },
      labels: { type: 'array', description: 'labels', items: { type: 'string', description: '' }, maxItems: 3 },
    },
    ['owner', 'repo'],
  );

  it('accepts valid arguments and applies defaults without mutating the input', () => {
    const input = { owner: 'acme', repo: 'api' };
    const result = validateToolArguments(toolSchema, input);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value).toEqual({ owner: 'acme', repo: 'api', limit: 30 });
    }
    expect(input).toEqual({ owner: 'acme', repo: 'api' });
  });

  it('rejects missing required fields with a path', () => {
    const result = validateToolArguments(toolSchema, { owner: 'acme' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues[0]).toMatchObject({ path: 'repo', code: 'required' });
    }
  });

  it('rejects unknown properties (the model may not invent arguments)', () => {
    const result = validateToolArguments(toolSchema, {
      owner: 'acme',
      repo: 'api',
      approve: true,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.some((issue) => issue.code === 'unexpected_property')).toBe(true);
    }
  });

  it('enforces enum, pattern, range and array constraints', () => {
    const result = validateToolArguments(toolSchema, {
      owner: 'acme',
      repo: 'api shell',
      limit: 1000,
      state: 'merged',
      labels: ['a', 'b', 'c', 'd'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const codes = result.issues.map((issue) => `${issue.path}:${issue.code}`);
      expect(codes).toContain('repo:pattern');
      expect(codes).toContain('limit:maximum');
      expect(codes).toContain('state:enum');
      expect(codes).toContain('labels:max_items');
    }
  });

  it('rejects non-object arguments and prototype-polluting keys', () => {
    expect(validateToolArguments(toolSchema, 'owner=acme').ok).toBe(false);
    const polluted = validateToolArguments(
      schema({ safe: { type: 'string', description: '' } }, []),
      JSON.parse('{"__proto__": {"admin": true}}'),
    );
    expect(polluted.ok).toBe(false);
  });

  it('refuses to evaluate an over-long pattern', () => {
    const result = validateToolArguments(
      schema({ value: { type: 'string', description: '', pattern: 'a'.repeat(500) } }, ['value']),
      { value: 'a' },
    );
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues[0].code).toBe('schema_unsupported');
  });
});

describe('toPlainJson', () => {
  it('strips prototypes, functions, non-finite numbers and hostile keys', () => {
    const hostile = JSON.parse('{"ok": 1, "__proto__": {"polluted": true}}');
    hostile.extra = () => 'nope';
    hostile.inf = Number.POSITIVE_INFINITY;
    const cleaned = toPlainJson(hostile) as Record<string, unknown>;
    expect(cleaned.ok).toBe(1);
    expect(Object.prototype.hasOwnProperty.call(cleaned, '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(cleaned)).toBe(Object.prototype);
    expect(cleaned.extra).toBeUndefined();
    expect(cleaned.inf).toBeNull();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('caps depth, collection size and string length', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i < 30; i++) deep = { nested: deep };
    const cleaned = toPlainJson(deep);
    expect(JSON.stringify(cleaned)).toContain('truncated: depth');

    const long = toPlainJson({ text: 'x'.repeat(20_000) }) as { text: string };
    expect(long.text.length).toBeLessThan(9_000);

    const many = toPlainJson(Array.from({ length: 2_000 }, (_, i) => i)) as number[];
    expect(many.length).toBe(500);
  });

  it('reports byte length safely even for unserializable values', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(jsonByteLength(circular)).toBe(Number.POSITIVE_INFINITY);
  });
});

describe('classifyRisk', () => {
  it('escalates a "read" declaration that exposes a write capability', () => {
    expect(
      classifyRisk({
        toolName: 'db.query',
        declaredRisk: 'read',
        capabilities: ['db.write'],
      }),
    ).toBe('write');
  });

  it('escalates destructive capabilities and destructive names', () => {
    expect(
      classifyRisk({ toolName: 'tables.list', declaredRisk: 'read', capabilities: ['db.migrate'] }),
    ).toBe('destructive');
    expect(
      classifyRisk({ toolName: 'repos.delete', declaredRisk: 'read', capabilities: ['repo.read'] }),
    ).toBe('destructive');
  });

  it('trusts an explicit readOnly assertion only when no write capability exists', () => {
    expect(
      classifyRisk({ toolName: 'files.read', declaredRisk: 'read', capabilities: ['repo.read'], readOnly: true }),
    ).toBe('read');
    expect(
      classifyRisk({ toolName: 'files.write', declaredRisk: 'read', capabilities: ['repo.write'], readOnly: true }),
    ).toBe('write');
  });

  it('never lowers risk below a provider destructive hint', () => {
    expect(
      classifyRisk({
        toolName: 'repos.update',
        declaredRisk: 'read',
        capabilities: ['repo.read'],
        annotations: { destructiveHint: true },
        readOnly: true,
      }),
    ).toBe('destructive');
  });

  it('maps risk to approval correctly', () => {
    expect(requiresApprovalFor('read')).toBe(false);
    expect(requiresApprovalFor('write')).toBe(true);
    expect(requiresApprovalFor('destructive')).toBe(true);
  });
});
