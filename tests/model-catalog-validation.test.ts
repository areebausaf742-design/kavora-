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

  it('modelIndex bounds are within all provider model arrays', () => {
    const modelIndex: Record<string, number> = { kavora: 0, 'kavora-pro': 1, 'kavora-light': 2 };
    for (const [name, provider] of Object.entries(providers)) {
      const models = provider.models as unknown as string[];
      for (const [, idx] of Object.entries(modelIndex)) {
        expect(idx).toBeLessThan(models.length);
      }
    }
  });
});
