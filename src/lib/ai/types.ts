import type { WebSearchErrorCode, WebSource } from '@/types/web-search';
import type { DeepResearchEvent } from '@/types/deep-research';

export const MODEL_IDS = ['kavora', 'kavora-pro', 'kavora-light'] as const;
export type ModelId = (typeof MODEL_IDS)[number];
export type EngineMode = 'live' | 'synthesizer';
export type MessageRole = 'system' | 'user' | 'assistant';

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; dataUrl: string; name?: string }
  | { type: 'document'; mimeType: 'application/pdf'; dataUrl: string; name: string }
  | { type: 'evidence'; text: string; name: string; references: Array<{ label: string; index?: number }> };

export interface ChatMessage { role: MessageRole; content: string; parts?: ChatContentPart[]; }
export interface ChatRequest { messages: ChatMessage[]; modelId: ModelId; extendedThinking: boolean; webSearch?: boolean; }
export interface ModelProfile { id: ModelId; name: string; description: string; maxTokens: number; contextWindow: 128000; temperature: number; }
export interface ValidationIssue { path: string; code: string; message: string; }

export type ChatStreamEvent =
  | DeepResearchEvent
  | { type: 'reasoning'; step: string }
  | { type: 'search'; status: 'searching' | 'synthesizing' | 'complete' | 'error'; sources?: WebSource[]; error?: { code: WebSearchErrorCode; message: string } }
  | { type: 'delta'; content: string }
  | { type: 'artifact'; artifact: { id: string; title: string; language: string; code: string; summary: string } }
  | { type: 'followups'; questions: string[] }
  | { type: 'usage'; inputTokens: number; outputTokens: number; totalTokens: number; provider: string; model: string }
  | { type: 'done' }
  | { type: 'error'; code: string; message: string; retryable?: boolean };
