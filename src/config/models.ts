import type { ModelOption } from '@/types/workspace';

/**
 * The model lineup shown to users.
 *
 * These are Kavora's own product tiers, not upstream provider models. The
 * server maps the selected id to an actual provider and model in
 * `src/lib/ai/model-router.ts`; the upstream choice is an implementation
 * detail and can change with availability.
 *
 * This list is shipped product configuration. Keep it out of
 * `src/lib/mock-threads.ts`, which holds local demo fixtures only.
 */
export const models: ModelOption[] = [
  { id: 'kavora', name: 'Kavora', badge: 'Everyday', description: 'Fast everyday answers' },
  { id: 'pro', name: 'Kavora Pro', badge: 'Pro', description: 'Deeper reasoning' },
  { id: 'light', name: 'Kavora Light', badge: 'Light', description: 'Lowest latency' },
];

export const DEFAULT_MODEL_ID = 'kavora';
