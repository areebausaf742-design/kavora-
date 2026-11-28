export type Thread = {
  id: string;
  title: string;
  updatedAt: string;
  group: 'Pinned' | 'Today' | 'Previous 7 Days';
  modelId: string;
};
export type ModelOption = { id: string; name: string; badge: string; description: string };

export type Artifact = {
  id: string;
  title: string;
  language: string;
  code: string;
};
export type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thoughts?: string[];
  artifact?: Artifact;
  status?: 'complete' | 'streaming' | 'stopped';
};
export type WorkspaceSnapshot = {
  version: 1;
  threads: Thread[];
  conversations: Record<string, Message[]>;
  activeId: string | null;
  modelId: string;
};
