export const providers = {
  openai: {
    name: 'OpenAI',
    env: 'OPENAI_API_KEY',
    base: 'https://api.openai.com/v1',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4.1-nano'],
  },
  anthropic: {
    name: 'Anthropic',
    env: 'ANTHROPIC_API_KEY',
    base: 'https://api.anthropic.com/v1',
    models: ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5'],
  },
  gemini: {
    name: 'Google Gemini',
    env: 'GEMINI_API_KEY',
    base: 'https://generativelanguage.googleapis.com/v1beta',
    models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'],
  },
  groq: {
    name: 'Groq',
    env: 'GROQ_API_KEY',
    base: 'https://api.groq.com/openai/v1',
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'llama-3.1-8b-instant'],
  },
  openrouter: {
    name: 'OpenRouter',
    env: 'OPENROUTER_API_KEY',
    base: 'https://openrouter.ai/api/v1',
    models: ['openai/gpt-4.1-mini', 'anthropic/claude-sonnet-4.6', 'google/gemini-2.5-flash-lite'],
  },
} as const;

export type Provider = keyof typeof providers;
export type Connection = { provider: Provider; model: string; apiKey: string };
export type Verification = {
  valid: boolean;
  provider: string;
  mode: 'live-cloud' | 'server-env' | 'local-fallback';
  latencyMs: number;
  message: string;
};
type Message = { role: 'system' | 'user' | 'assistant'; content: string };
export const isProvider = (value: unknown): value is Provider =>
  typeof value === 'string' && Object.hasOwn(providers, value);
export const isModel = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,199}$/.test(value);
export const isApiKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[!-~]{8,512}$/.test(value);

export function resolveConnection(headers: Headers, fallback?: Provider): Connection | null {
  const provider = headers.get('x-kavora-provider') ?? fallback;
  if (!isProvider(provider)) return null;
  const model = headers.get('x-kavora-model') ?? providers[provider].models[0];
  const apiKey =
    headers.get('x-kavora-api-key') ??
    (typeof window === 'undefined' ? process.env[providers[provider].env] : undefined);
  return isModel(model) && isApiKey(apiKey) ? { provider, model, apiKey } : null;
}

function auth({ provider, apiKey }: Connection): Record<string, string> {
  if (provider === 'anthropic')
    return {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      ...(typeof window !== 'undefined'
        ? { 'anthropic-dangerous-direct-browser-access': 'true' }
        : {}),
    };
  if (provider === 'gemini') return { 'x-goog-api-key': apiKey };
  return { Authorization: `Bearer ${apiKey}` };
}

export async function verifyConnection(
  connection: Connection,
  signal?: AbortSignal,
): Promise<Verification> {
  const { provider, model } = connection;
  const start = performance.now();
  let valid = false;
  let message = 'The provider could not be reached. Check network access and browser CORS support.';
  try {
    // OpenRouter's key endpoint and Groq's catalog authenticate without generating tokens.
    const path =
      provider === 'openrouter'
        ? '/key'
        : provider === 'groq'
          ? '/models'
          : `/models/${encodeURIComponent(model)}`;
    const response = await fetch(`${providers[provider].base}${path}`, {
      headers: auth(connection),
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(8000)])
        : AbortSignal.timeout(8000),
    });
    valid = response.ok;
    message = valid
      ? provider === 'openrouter' || provider === 'groq'
        ? 'Connection verified; model access was not tested.'
        : 'Connection and model verified.'
      : `Provider rejected verification (HTTP ${response.status}).`;
    await response.body?.cancel();
  } catch {
    /* Never expose upstream errors or credentials. */
  }
  return {
    valid,
    provider,
    mode: valid ? 'live-cloud' : 'local-fallback',
    latencyMs: Math.round(performance.now() - start),
    message,
  };
}

export async function* streamProvider(
  connection: Connection,
  messages: Message[],
  signal?: AbortSignal,
): AsyncGenerator<string> {
  const { provider, model } = connection;
  const system = messages
    .filter((m) => m.role === 'system')
    .map((m) => m.content)
    .join('\n');
  const turns = messages.filter((m) => m.role !== 'system');
  let path = '/chat/completions';
  let body: object = { model, messages, stream: true };
  if (provider === 'anthropic') {
    path = '/messages';
    body = {
      model,
      messages: turns,
      ...(system ? { system } : {}),
      stream: true,
      max_tokens: 4096,
    };
  } else if (provider === 'gemini') {
    path = `/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    body = {
      contents: turns.map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    };
  }
  const timeout = AbortSignal.timeout(120000);
  const response = await fetch(`${providers[provider].base}${path}`, {
    method: 'POST',
    headers: { ...auth(connection), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    redirect: 'error',
    cache: 'no-store',
    credentials: 'omit',
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Provider stream unavailable (HTTP ${response.status}).`);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += value;
      let newline: number;
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, '');
        buffer = buffer.slice(newline + 1);
        if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
        if (line || !data.length) continue;
        const payload = data.join('\n');
        data = [];
        if (payload === '[DONE]') return;
        const event = JSON.parse(payload);
        if (event.error || event.type === 'error')
          throw new Error('Provider interrupted the stream.');
        const text =
          provider === 'gemini'
            ? event.candidates?.[0]?.content?.parts
                ?.map((part: { text?: string; thought?: boolean }) =>
                  part.thought ? '' : (part.text ?? ''),
                )
                .join('')
            : provider === 'anthropic'
              ? event.delta?.text
              : event.choices?.[0]?.delta?.content;
        if (typeof text === 'string' && text) yield text;
      }
    }
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
