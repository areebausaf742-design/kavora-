export type Thread = {
  id: string;
  title: string;
  updatedAt: string;
  group: 'Pinned' | 'Today' | 'Previous 7 Days';
  modelId: string;
};
export type ModelOption = { id: string; name: string; badge: string; description: string };
