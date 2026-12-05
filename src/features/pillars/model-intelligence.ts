import { selectKavoraTier, type KavoraTier } from './pillar-registry';

export type ModelHealth = Record<KavoraTier, { available: boolean; latencyMs?: number }>;
export type ModelTask = Parameters<typeof selectKavoraTier>[0];

export function selectHealthyKavoraTier(task: ModelTask, health: ModelHealth): KavoraTier {
  const preferred = selectKavoraTier(task);
  if (health[preferred].available) return preferred;
  const fallbacks: KavoraTier[] = preferred === 'pro' ? ['kavora', 'light'] : ['kavora', 'pro', 'light'];
  return fallbacks.find((tier) => health[tier].available) ?? preferred;
}

export function compareKavoraTiers(task: ModelTask, health: ModelHealth) {
  const recommended = selectHealthyKavoraTier(task, health);
  return (['kavora', 'pro', 'light'] as KavoraTier[]).map((tier) => ({
    tier,
    available: health[tier].available,
    latencyMs: health[tier].latencyMs ?? null,
    recommended: tier === recommended,
  }));
}

export function nextFallback(current: KavoraTier, health: ModelHealth): KavoraTier | null {
  const order: Record<KavoraTier, KavoraTier[]> = {
    pro: ['kavora', 'light'],
    kavora: ['pro', 'light'],
    light: ['kavora', 'pro'],
  };
  return order[current].find((tier) => health[tier].available) ?? null;
}
