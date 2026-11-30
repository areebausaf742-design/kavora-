/**
 * Build the chat context for an owner + conversation from stored settings.
 * Called from the chat route; the result is applied to the system prompt
 * without changing provider, timeout, or streaming code.
 */

import { listMemories, readSettings } from '@/server/settings/store';
import {
  DEFAULT_EXTENDED_SETTINGS,
  parseExtendedSettings,
  type ExtendedSettings,
} from '@/server/settings/schema';

export interface ChatContext {
  settings: ExtendedSettings;
  systemPrompt: string;
  followUps: boolean;
  temporaryChat: boolean;
  responseStyle: string;
}

export const PRESET_FRAGMENTS: Record<string, string> = {
  balanced: 'Use clear reasoning with practical examples.',
  concise: 'Answer directly with no preamble and no filler.',
  technical: 'Cover implementation detail, edge cases, and trade-offs.',
  explanatory: 'Explain step by step for someone new to the topic.',
  detailed: 'Explain step by step for someone new to the topic.',
};

/**
 * Load the owner's settings + memories and build the system-prompt fragment.
 * Never throws: failures fall back to defaults so chat stays available.
 */
export async function buildChatContext(
  owner: { id: string },
  conversation?: unknown,
): Promise<ChatContext> {
  void conversation;
  let settings: ExtendedSettings = {
    appearance: { ...DEFAULT_EXTENDED_SETTINGS.appearance },
    chat: { ...DEFAULT_EXTENDED_SETTINGS.chat },
    voice: { ...DEFAULT_EXTENDED_SETTINGS.voice },
    artifacts: { ...DEFAULT_EXTENDED_SETTINGS.artifacts },
  };
  try {
    const stored = await readSettings(owner.id);
    if (stored) settings = parseExtendedSettings(stored.data);
  } catch {
    // Defaults apply; chat must not fail on settings reads.
  }

  let memoriesText = '';
  try {
    const memories = await listMemories(owner.id);
    if (memories.length > 0) {
      memoriesText = memories
        .slice(0, 20)
        .map((m) => `- ${m.text}`)
        .join('\n');
    }
  } catch {
    // Memories are best effort.
  }

  const style = settings.chat.responseStyle;
  const fragment = PRESET_FRAGMENTS[style] ?? PRESET_FRAGMENTS.balanced;
  const instructions = settings.chat.customInstructions || settings.chat.systemInstructions;

  const parts: string[] = [fragment];
  if (instructions.trim()) parts.push(instructions.trim());
  if (memoriesText) parts.push(`Remember:\n${memoriesText}`);

  return {
    settings,
    systemPrompt: parts.join('\n\n'),
    followUps: settings.chat.followUps,
    temporaryChat: settings.chat.temporaryChat,
    responseStyle: style,
  };
}
