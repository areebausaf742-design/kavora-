import type { SearchState } from '@/types/web-search';
import type { ResearchState, VerifiedClaim } from '@/types/deep-research';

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
export type MessageError = {
  code: string;
  message: string;
};

export type MessageAttachment = {
  id: string;
  name: string;
  kind: 'text' | 'image';
  mime?: string;
  text?: string;
  /** In-memory / session image bytes (base64, no prefix). */
  data?: string;
  previewUrl?: string;
};

export type Message = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  attachments?: MessageAttachment[];
  thoughts?: string[];
  artifact?: Artifact;
  status?: 'complete' | 'streaming' | 'stopped' | 'error';
  /** Structured error attached when a turn fails. */
  error?: MessageError;
  /** User turns: the Web Search mode the turn was sent with (restored on edit/retry). */
  webSearch?: boolean;
  /** User turns: the Deep Research mode the turn was sent with (restored on edit/retry). */
  deepResearch?: boolean;
  /** Assistant turns: web-search progress, retrieved sources, and any failure. */
  search?: SearchState;
  /** Assistant turns: deep-research progress + persisted run summary (badges survive reloads). */
  research?: ResearchState;
  /** Assistant turns: programmatically verified claims with verbatim quotes. */
  verifiedClaims?: VerifiedClaim[];
};

/** User-owned workspace preferences edited through the Settings dialog. */
export type WorkspaceSettings = {
  /** Extra instructions prepended as client context on every live request. */
  systemInstructions: string;
  /** Whether new replies start with extended thinking enabled. */
  defaultExtendedThinking: boolean;
};

/** Real usage reported by the /api/chat `meta` stream event (or the local synthesizer). */
export type StreamTelemetry = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  mode: 'live' | 'synthesizer';
};

export type WorkspaceSnapshot = {
  version: 1;
  threads: Thread[];
  conversations: Record<string, Message[]>;
  activeId: string | null;
  modelId: string;
  settings: WorkspaceSettings;
};
