// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { providers } from '@/lib/ai/provider-client';
import { REASONING_TARGETS } from '@/lib/ai/model-router';

describe('AI model catalog validation (Fix 3)', () => {
  it('every model in REASONING_TARGETS exists in at least one provider catalog', () => {
    const allCatalogModels = new Set<string>();
    for (const provider of Object.values(providers)) {
      for (const model of provider.models) allCatalogModels.add(model);
    }
    for (const target of REASONING_TARGETS) {
      expect(allCatalogModels.has(target.model)).toBe(true);
    }
  });

  it('every provider models array has no duplicates', () => {
    for (const [name, provider] of Object.entries(providers)) {
      const models = provider.models as string[];
      const unique = new Set(models);
      expect(unique.size).toBe(models.length);
    }
  });

  it('modelIndex bounds are within all provider model arrays', () => {
    const modelIndex: Record<string, number> = { kavora: 0, 'kavora-pro': 1, 'kavora-light': 2 };
    for (const [name, provider] of Object.entries(providers)) {
      const models = provider.models as string[];
      for (const [, idx] of Object.entries(modelIndex)) {
        expect(idx).toBeLessThan(models.length);
      }
    }
  });
});
