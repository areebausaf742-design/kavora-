import type { ModelOption, Thread } from '@/types/workspace';
export const models: ModelOption[] = [
  { id: 'kavora', name: 'Kavora', badge: 'Everyday', description: 'Fast everyday reasoning' },
  { id: 'pro', name: 'Kavora Pro', badge: 'Pro', description: 'Deep analysis & coding' },
  { id: 'light', name: 'Kavora Light', badge: 'Light', description: 'Instant concise answers' },
];
export const initialThreads: Thread[] = [
  ['1', 'Product launch roadmap', 'Pinned', 'pro'],
  ['2', 'Writing that sounds like me', 'Pinned', 'kavora'],
  ['3', 'Plan a calmer workweek', 'Today', 'kavora'],
  ['4', 'Review the API architecture', 'Today', 'pro'],
  ['5', 'Weekend in the mountains', 'Previous 7 Days', 'light'],
  ['6', 'Notes from customer interviews', 'Previous 7 Days', 'kavora'],
].map(([id, title, group, modelId]) => ({
  id,
  title,
  group: group as Thread['group'],
  modelId,
  updatedAt: '2026-11-28T06:00:00Z',
}));
