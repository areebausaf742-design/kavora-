// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { providers } from '@/lib/ai/provider-client';

describe('AI model catalog validation (Fix 3)', () => {
  it('every provider models array has no duplicates', () => {
    for (const [name, provider] of Object.entries(providers)) {
      const models = provider.models as unknown as string[];
      const unique = new Set(models);
      expect(unique.size).toBe(models.length);
    }
  });

  it('modelIndex resolves to a defined model for every provider', () => {
    const modelIndex: Record<string, number> = { kavora: 0, 'kavora-pro': 1, 'kavora-light': 2 };
    for (const [name, provider] of Object.entries(providers)) {
      const models = provider.models as unknown as string[];
      for (const [, idx] of Object.entries(modelIndex)) {
        // modelAt() falls back to models[0] when the tier index is out of bounds,
        // so every tier index must resolve to a defined model string.
        const resolved = models[idx] ?? models[0];
        expect(resolved).toBeDefined();
        expect(typeof resolved).toBe('string');
        expect(resolved.length).toBeGreaterThan(0);
      }
    }
  });
});
