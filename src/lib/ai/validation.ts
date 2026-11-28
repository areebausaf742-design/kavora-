import { DEFAULT_MODEL_ID, MODEL_ID_ALIASES, MODEL_PROFILES } from '@/config/persona';
import { MODEL_IDS } from '@/lib/ai/types';
import type { ChatMessage, ChatRequest, ModelId, ValidationIssue } from '@/lib/ai/types';

export const MAX_MESSAGE_LENGTH = 32_000;

export type ChatValidationResult =
  { success: true; data: ChatRequest } | { success: false; errors: ValidationIssue[] };

const VALID_ROLES = ['system', 'user', 'assistant'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeModelId(value: string): ModelId | undefined {
  if (MODEL_IDS.includes(value as ModelId)) return value as ModelId;
  return MODEL_ID_ALIASES[value];
}

/** Validate and normalize an untrusted POST /api/chat JSON payload. */
export function validateChatRequest(payload: unknown): ChatValidationResult {
  const errors: ValidationIssue[] = [];

  if (!isRecord(payload)) {
    return {
      success: false,
      errors: [
        {
          path: '',
          code: 'invalid_type',
          message: 'Request body must be a JSON object.',
        },
      ],
    };
  }

  const messages: ChatMessage[] = [];
  const rawMessages = payload.messages;

  if (!Array.isArray(rawMessages)) {
    errors.push({
      path: 'messages',
      code: 'invalid_type',
      message: 'Messages must be an array.',
    });
  } else if (rawMessages.length === 0) {
    errors.push({
      path: 'messages',
      code: 'too_small',
      message: 'At least one message is required.',
    });
  } else {
    rawMessages.forEach((rawMessage, index) => {
      const path = `messages[${index}]`;

      if (!isRecord(rawMessage)) {
        errors.push({
          path,
          code: 'invalid_type',
          message: 'Each message must be an object.',
        });
        return;
      }

      const role = rawMessage.role;
      const content = rawMessage.content;
      let isValidMessage = true;

      if (typeof role !== 'string' || !VALID_ROLES.includes(role as (typeof VALID_ROLES)[number])) {
        errors.push({
          path: `${path}.role`,
          code: 'invalid_role',
          message: 'Role must be system, user, or assistant.',
        });
        isValidMessage = false;
      }

      if (typeof content !== 'string') {
        errors.push({
          path: `${path}.content`,
          code: 'invalid_type',
          message: 'Message content must be a string.',
        });
        isValidMessage = false;
      } else {
        if (content.trim().length === 0) {
          errors.push({
            path: `${path}.content`,
            code: 'too_small',
            message: 'Message content must not be empty.',
          });
          isValidMessage = false;
        }

        if (content.length > MAX_MESSAGE_LENGTH) {
          errors.push({
            path: `${path}.content`,
            code: 'too_big',
            message: `Message content must not exceed ${MAX_MESSAGE_LENGTH} characters.`,
          });
          isValidMessage = false;
        }
      }

      if (isValidMessage) {
        messages.push({ role: role as ChatMessage['role'], content: content as string });
      }
    });
  }

  let modelId: ModelId = DEFAULT_MODEL_ID;
  if (payload.modelId !== undefined) {
    if (typeof payload.modelId !== 'string') {
      errors.push({
        path: 'modelId',
        code: 'invalid_type',
        message: 'Model ID must be a string.',
      });
    } else {
      const normalizedModelId = normalizeModelId(payload.modelId);
      if (!normalizedModelId || !MODEL_PROFILES[normalizedModelId]) {
        errors.push({
          path: 'modelId',
          code: 'invalid_model',
          message: `Model ID must be one of: ${MODEL_IDS.join(', ')}.`,
        });
      } else {
        modelId = normalizedModelId;
      }
    }
  }

  let extendedThinking = false;
  if (payload.extendedThinking !== undefined) {
    if (typeof payload.extendedThinking !== 'boolean') {
      errors.push({
        path: 'extendedThinking',
        code: 'invalid_type',
        message: 'Extended thinking must be a boolean.',
      });
    } else {
      extendedThinking = payload.extendedThinking;
    }
  }

  if (errors.length > 0) return { success: false, errors };

  return {
    success: true,
    data: {
      messages,
      modelId,
      extendedThinking,
    },
  };
}
