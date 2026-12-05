export type MultimodalPart =
  | { type: 'text'; text: string }
  | { type: 'image'; mimeType: string; base64: string }
  | { type: 'document'; mimeType: 'application/pdf'; base64: string; name: string };

export type MultimodalMessage = { role: 'system' | 'user' | 'assistant'; parts: MultimodalPart[] };

function data(base64OrUrl: string): string { return base64OrUrl.includes(',') ? base64OrUrl.slice(base64OrUrl.indexOf(',') + 1) : base64OrUrl; }

/** Converts trusted app message parts to OpenAI Responses API input content. */
export function toOpenAIContent(parts: MultimodalPart[]): Array<Record<string, unknown>> {
  return parts.map((part) => part.type === 'text'
    ? { type: 'input_text', text: part.text }
    : part.type === 'image'
      ? { type: 'input_image', image_url: `data:${part.mimeType};base64,${data(part.base64)}` }
      : { type: 'input_file', filename: part.name, file_data: `data:application/pdf;base64,${data(part.base64)}` });
}

/** Converts to Anthropic Messages content blocks. PDF documents remain documents, not base64 text. */
export function toAnthropicContent(parts: MultimodalPart[]): Array<Record<string, unknown>> {
  return parts.map((part) => part.type === 'text'
    ? { type: 'text', text: part.text }
    : part.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: part.mimeType, data: data(part.base64) } }
      : { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: data(part.base64) }, title: part.name });
}

/** Converts to Gemini generateContent parts. */
export function toGeminiContent(parts: MultimodalPart[]): Array<Record<string, unknown>> {
  return parts.map((part) => part.type === 'text'
    ? { text: part.text }
    : { inlineData: { mimeType: part.mimeType, data: data(part.base64) } });
}

export function assertProviderSupportsParts(provider: string, parts: MultimodalPart[]): void {
  const hasBinary = parts.some((part) => part.type !== 'text');
  if (hasBinary && !['openai', 'anthropic', 'gemini', 'openrouter'].includes(provider)) throw new Error(`${provider} does not support the attached image or document. Choose Kavora or another vision-capable model.`);
}
