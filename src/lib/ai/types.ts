import type { ChatImagePart } from '@/lib/ai/image-attachments';
import type { WebSearchErrorCode, WebSource } from '@/types/web-search';
import type { DeepResearchEvent } from '@/types/deep-research';

export const MODEL_IDS = ['kavora', 'kavora-pro', 'kavora-light'] as const;

export type ModelId = (typeof MODEL_IDS)[number];
export type EngineMode = 'live' | 'synthesizer';
export type MessageRole = 'system' | 'user' | 'assistant';

export interface ChatMessage {
  role: MessageRole;
  content: string;
  /** Vision payload for the latest user turn. Must be sent as native image parts. */
  images?: ChatImagePart[];
}

export interface ChatRequest {
  messages: ChatMessage[];
  modelId: ModelId;
  extendedThinking: boolean;
  /** When true, the latest user turn is answered from live web-search evidence. */
  webSearch?: boolean;
}

export interface ModelProfile {
  id: ModelId;
  name: string;
  description: string;
  maxTokens: number;
  contextWindow: 128000;
  temperature: number;
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export type ChatStreamEvent =
  | DeepResearchEvent
  | { type: 'reasoning'; step: string }
  | {
      type: 'search';
      status: 'searching' | 'synthesizing' | 'complete' | 'error';
      sources?: WebSource[];
      error?: { code: WebSearchErrorCode; message: string };
    }
  | { type: 'delta'; content: string }
  | {
      type: 'artifact';
      artifact: {
        id: string;
        title: string;
        language: string;
        code: string;
        summary: string;
      };
    }
  | {
      type: 'meta';
      usage: {
        promptTokens: number;
        completionTokens: number;
        totalTokens: number;
        latencyMs: number;
        mode: EngineMode;
        /**
         * `provider` only when the live upstream reported both counts; otherwise
         * `estimated` (approximate characters / 4, never a billed figure).
         */
        usageSource: 'provider' | 'estimated';
      };
    }
  | {
      type: 'error';
      code:
        | 'provider_auth'
        | 'provider_model'
        | 'provider_quota'
        | 'provider_unavailable'
        | 'timeout'
        | 'empty'
        | 'vision_unsupported';
      message: string;
    }
  | { type: 'done' };
