/**
 * Server-owned extended settings schema for the Kavora settings backend.
 *
 * Extends the client schema (appearance + chat) additively with the fields
 * the settings backend needs: technical/explanatory presets, followUps,
 * temporaryChat, customInstructions (max 1500), voice, and artifacts canvas.
 * Existing fields keep their names and limits so the current UI keeps
 * working; new fields are optional in patches and defaulted on read.
 */

import { z } from 'zod';
import { DEFAULT_SETTINGS as CLIENT_DEFAULTS } from '@/features/settings/settings-schema';

export const CUSTOM_INSTRUCTIONS_MAX = 1500;
export const SYSTEM_INSTRUCTIONS_MAX = 8000;

export const RESPONSE_STYLE_VALUES = [
  'concise',
  'balanced',
  'detailed',
  'technical',
  'explanatory',
] as const;

export type ResponseStyle = (typeof RESPONSE_STYLE_VALUES)[number];

export interface ExtendedSettings {
  appearance: {
    theme: 'system' | 'light' | 'dark';
    textSize: 'small' | 'default' | 'large';
  };
  chat: {
    responseStyle: ResponseStyle;
    defaultExtendedThinking: boolean;
    webSearchDefault: boolean;
    systemInstructions: string;
    customInstructions: string;
    followUps: boolean;
    temporaryChat: boolean;
  };
  voice: {
    voiceURI: string;
    playbackSpeed: number;
    autoRead: boolean;
  };
  artifacts: {
    canvasEnabled: boolean;
  };
}

export const DEFAULT_EXTENDED_SETTINGS: ExtendedSettings = {
  appearance: { ...CLIENT_DEFAULTS.appearance },
  chat: {
    responseStyle: 'balanced',
    defaultExtendedThinking: false,
    webSearchDefault: false,
    systemInstructions: '',
    customInstructions: '',
    followUps: false,
    temporaryChat: false,
  },
  voice: { voiceURI: '', playbackSpeed: 1, autoRead: false },
  artifacts: { canvasEnabled: true },
};

const responseStyleSchema = z.enum(RESPONSE_STYLE_VALUES);

const appearancePatch = z.strictObject({
  theme: z.enum(['system', 'light', 'dark']).optional(),
  textSize: z.enum(['small', 'default', 'large']).optional(),
});

const chatPatch = z.strictObject({
  responseStyle: responseStyleSchema.optional(),
  defaultExtendedThinking: z.boolean().optional(),
  webSearchDefault: z.boolean().optional(),
  systemInstructions: z.string().max(SYSTEM_INSTRUCTIONS_MAX).optional(),
  customInstructions: z.string().max(CUSTOM_INSTRUCTIONS_MAX).optional(),
  followUps: z.boolean().optional(),
  temporaryChat: z.boolean().optional(),
});

const voicePatch = z.strictObject({
  voiceURI: z.string().max(500).optional(),
  playbackSpeed: z.number().min(0.5).max(3).optional(),
  autoRead: z.boolean().optional(),
});

const artifactsPatch = z.strictObject({
  canvasEnabled: z.boolean().optional(),
});

export const extendedSettingsPatchSchema = z.strictObject({
  appearance: appearancePatch.optional(),
  chat: chatPatch.optional(),
  voice: voicePatch.optional(),
  artifacts: artifactsPatch.optional(),
});

export type ExtendedSettingsPatch = z.infer<typeof extendedSettingsPatchSchema>;

/** Deep-merge a partial patch over a full settings object. */
export function mergeExtendedSettings(
  base: ExtendedSettings,
  patch: ExtendedSettingsPatch,
): ExtendedSettings {
  return {
    appearance: { ...base.appearance, ...(patch.appearance ?? {}) },
    chat: { ...base.chat, ...(patch.chat ?? {}) },
    voice: { ...base.voice, ...(patch.voice ?? {}) },
    artifacts: { ...base.artifacts, ...(patch.artifacts ?? {}) },
  };
}

/**
 * Validate untrusted stored data and merge it over the server defaults.
 * Malformed data falls back to defaults (never throws).
 */
export function parseExtendedSettings(data: unknown): ExtendedSettings {
  const parsed = extendedSettingsPatchSchema.safeParse(data);
  if (!parsed.success) {
    return {
      appearance: { ...DEFAULT_EXTENDED_SETTINGS.appearance },
      chat: { ...DEFAULT_EXTENDED_SETTINGS.chat },
      voice: { ...DEFAULT_EXTENDED_SETTINGS.voice },
      artifacts: { ...DEFAULT_EXTENDED_SETTINGS.artifacts },
    };
  }
  return mergeExtendedSettings(DEFAULT_EXTENDED_SETTINGS, parsed.data);
}

/** Validate a fully merged settings object (used after PATCH merge). */
export function validateExtendedSettings(data: unknown): boolean {
  return extendedSettingsPatchSchema.safeParse(data).success;
}
