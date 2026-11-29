import type { ChatMessage } from '@/lib/ai/types';

export type SpeedTier = 'instant' | 'fast' | 'deep';
export type ThinkingLevel = 'minimal' | 'low' | 'high';
export interface SpeedPlan {
  tier: SpeedTier;
  /** ms allowed for the first token from ONE provider lane. */
  firstTokenMs: number;
  maxOutputTokens: number;
  thinkingLevel: ThinkingLevel;
  /** Allow network tool lookups (live intelligence) before answering. */
  allowNetworkTools: boolean;
  /** Skip the long style-enhancer system prompt. */
  slimPrompt: boolean;
}

const INSTANT_PATTERN =
  /^\s*(?:hi+|hello+|hey+|yo+|hola|namaste|good\s+(?:morning|afternoon|evening|night)|thanks?(?:\s+you)?|thx|who\s+are\s+you|what\s+are\s+you|what\s+can\s+you\s+do)\s*[!?.]*\s*$/i;
const DEEP_PATTERN =
  /```|\b(?:architecture|architect|design|implement|refactor|debug|optimi[sz]e|algorithm|prove|derive|step[- ]by[- ]step|in detail|detailed|compare|trade-?offs?|essay|report|analy[sz]e|audit|roadmap|full code|write (?:me )?(?:a |an |the )?(?:\w+ ){0,3}(?:code|script|program|function|class|app|component|api))\b/i;

export function latestUserText(messages: ChatMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]!;
    if (message.role === 'user') return message.content.trim();
  }
  return '';
}

export function instantKind(messages: ChatMessage[]): 'greeting' | 'thanks' | null {
  const text = latestUserText(messages);
  if (text.length > 48 || !INSTANT_PATTERN.test(text)) return null;
  return /^\s*(?:thanks?|thx)/i.test(text) ? 'thanks' : 'greeting';
}

export function planSpeed(input: {
  messages: ChatMessage[];
  extendedThinking: boolean;
  modelId: string;
  webSearch?: boolean;
}): SpeedPlan {
  const text = latestUserText(input.messages);
  if (input.webSearch) {
    return { tier: 'fast', firstTokenMs: 12_000, maxOutputTokens: 3072, thinkingLevel: 'low', allowNetworkTools: false, slimPrompt: false };
  }
  if (!input.extendedThinking && instantKind(input.messages)) {
    return { tier: 'instant', firstTokenMs: 0, maxOutputTokens: 0, thinkingLevel: 'minimal', allowNetworkTools: false, slimPrompt: true };
  }
  const deep =
    input.extendedThinking || input.modelId === 'kavora-pro' || text.length > 600 || DEEP_PATTERN.test(text);
  if (deep) {
    return { tier: 'deep', firstTokenMs: 25_000, maxOutputTokens: 8192, thinkingLevel: 'high', allowNetworkTools: true, slimPrompt: false };
  }
  const short = text.length <= 280;
  return {
    tier: 'fast',
    firstTokenMs: 6_000,
    maxOutputTokens: short ? 1536 : 3072,
    thinkingLevel: short ? 'minimal' : 'low',
    allowNetworkTools: false,
    slimPrompt: true,
  };
}
