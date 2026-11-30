import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ComposerDock } from '@/components/chat/ComposerDock';
import { createChatStream } from '@/lib/ai/engine';
import {
  imageMagicMatches,
  MAX_IMAGES_PER_MESSAGE,
  parseChatImages,
} from '@/lib/ai/image-attachments';
import { geminiPartsFor, openAiContentFor, anthropicContentFor } from '@/lib/ai/provider-client';
import { validateChatRequest } from '@/lib/ai/validation';
import type { ValidatedChatRequest } from '@/lib/ai/validation';

const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const JPEG_B64 = Buffer.from(
  new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
).toString('base64');
const WEBP_B64 = Buffer.from(
  Uint8Array.from([
    0x52, 0x49, 0x46, 0x46, 0x18, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
  ]),
).toString('base64');

const sse = (frames: unknown[]) =>
  new Response(frames.map((f) => `data: ${JSON.stringify(f)}\n\n`).join('') + 'data: [DONE]\n\n', {
    headers: { 'content-type': 'text/event-stream' },
  });

async function drain(stream: ReadableStream<Uint8Array>) {
  return (await new Response(stream).text())
    .split(/\r?\n\r?\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice(6)) as Record<string, unknown>);
}

function bodyOf(mock: ReturnType<typeof vi.fn>, index = 0) {
  return JSON.parse(String(mock.mock.calls[index]?.[1]?.body ?? '{}')) as Record<string, unknown>;
}

beforeEach(() => {
  vi.stubEnv('OPENAI_API_KEY', '');
  vi.stubEnv('ANTHROPIC_API_KEY', '');
  vi.stubEnv('GEMINI_API_KEY', '');
  vi.stubEnv('GROQ_API_KEY', '');
  vi.stubEnv('OPENROUTER_API_KEY', '');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('image attachment validation', () => {
  it('accepts PNG, JPEG, and WebP payloads', () => {
    expect(imageMagicMatches('image/png', PNG_B64)).toBe(true);
    expect(imageMagicMatches('image/jpeg', JPEG_B64)).toBe(true);
    expect(imageMagicMatches('image/webp', WEBP_B64)).toBe(true);
    const parsed = parseChatImages([
      { mime: 'image/png', data: PNG_B64 },
      { mime: 'image/jpeg', data: JPEG_B64 },
      { mime: 'image/webp', data: WEBP_B64 },
    ]);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.images).toHaveLength(3);
  });

  it('rejects unsupported files, too many images, and malformed bytes', () => {
    expect(parseChatImages([{ mime: 'image/gif', data: PNG_B64 }]).ok).toBe(false);
    expect(parseChatImages([{ mime: 'image/png', data: 'not-base64!!' }]).ok).toBe(false);
    expect(parseChatImages([{ mime: 'image/png', data: JPEG_B64 }]).ok).toBe(false);
    expect(
      parseChatImages(
        Array.from({ length: MAX_IMAGES_PER_MESSAGE + 1 }, () => ({
          mime: 'image/png',
          data: PNG_B64,
        })),
      ),
    ).toMatchObject({ ok: false });
    const huge = 'A'.repeat(6_000_000);
    expect(parseChatImages([{ mime: 'image/png', data: huge }]).ok).toBe(false);
  });

  it('allows image-only user turns and keeps text-only chat valid', () => {
    const withImage = validateChatRequest({
      messages: [{ role: 'user', content: '', images: [{ mime: 'image/png', data: PNG_B64 }] }],
    });
    expect(withImage.success).toBe(true);
    const textOnly = validateChatRequest({
      messages: [{ role: 'user', content: 'Hello there.' }],
    });
    expect(textOnly.success).toBe(true);
    const empty = validateChatRequest({ messages: [{ role: 'user', content: '   ' }] });
    expect(empty.success).toBe(false);
  });
});

describe('provider image serialization', () => {
  const message = {
    role: 'user' as const,
    content: 'What does this screenshot show?',
    images: [{ mime: 'image/png' as const, data: PNG_B64, name: 'shot.png' }],
  };

  it('sends Gemini inlineData parts with the image bytes and text together', () => {
    const parts = geminiPartsFor(message);
    expect(parts).toEqual([
      { text: 'What does this screenshot show?' },
      { inlineData: { mimeType: 'image/png', data: PNG_B64 } },
    ]);
  });

  it('uses OpenAI image_url and Anthropic base64 image blocks', () => {
    expect(openAiContentFor(message)).toEqual([
      { type: 'text', text: 'What does this screenshot show?' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_B64}` } },
    ]);
    expect(anthropicContentFor(message)).toEqual([
      { type: 'text', text: 'What does this screenshot show?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_B64 } },
    ]);
  });
});

describe('live Gemini image requests', () => {
  const request = {
    messages: [
      {
        role: 'user' as const,
        content: 'Describe this UI',
        images: [{ mime: 'image/png' as const, data: PNG_B64 }],
      },
    ],
    modelId: 'kavora' as const,
    extendedThinking: false,
    providerConfig: { provider: 'gemini' as const, apiKey: 'gemini-test-key-0001' },
  } satisfies ValidatedChatRequest;

  it('puts real image bytes on the Gemini stream request', async () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      sse([{ candidates: [{ content: { parts: [{ text: 'A login form.' }] } }] }]),
    );
    vi.stubGlobal('fetch', upstream);
    const events = await drain(
      createChatStream(request, { fetchImpl: upstream, headers: new Headers() }),
    );
    expect(upstream).toHaveBeenCalled();
    const body = bodyOf(upstream);
    const contents = body.contents as Array<{ parts: Array<Record<string, unknown>> }>;
    const parts = contents.at(-1)?.parts ?? [];
    expect(parts.some((part) => part.text === 'Describe this UI')).toBe(true);
    expect(
      parts.some((part) => {
        const inline = part.inlineData as { mimeType?: string; data?: string } | undefined;
        return inline?.mimeType === 'image/png' && inline.data === PNG_B64;
      }),
    ).toBe(true);
    expect(
      events.some((event) => event.type === 'delta' && event.content === 'A login form.'),
    ).toBe(true);
  });

  it('fails over from a temporary Gemini outage to a vision-capable OpenAI lane', async () => {
    vi.stubEnv('GEMINI_API_KEY', 'gemini-server-key-0001');
    vi.stubEnv('OPENAI_API_KEY', 'openai-server-key-0001');
    const upstream = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.includes('generativelanguage')) {
        return new Response('unavailable', { status: 503 });
      }
      return sse([{ choices: [{ delta: { content: 'I can see the screenshot.' } }] }]);
    });
    const events = await drain(
      createChatStream(
        {
          messages: request.messages,
          modelId: 'kavora',
          extendedThinking: false,
        },
        { fetchImpl: upstream, headers: new Headers({ 'x-kavora-default-live': 'false' }) },
      ),
    );
    const openaiCall = upstream.mock.calls.find((call) =>
      String(call[0]).includes('api.openai.com'),
    );
    expect(openaiCall).toBeTruthy();
    const body = JSON.parse(String(openaiCall?.[1]?.body ?? '{}')) as {
      messages: Array<{ content: unknown }>;
    };
    const content = body.messages.find((message) => Array.isArray(message.content))
      ?.content as Array<Record<string, unknown>>;
    expect(content?.some((part) => part.type === 'image_url')).toBe(true);
    expect(events.some((event) => event.type === 'delta')).toBe(true);
  });

  it('returns a clear error when the selected provider cannot see images', async () => {
    const events = await drain(
      createChatStream(
        {
          messages: request.messages,
          modelId: 'kavora',
          extendedThinking: false,
          providerConfig: { provider: 'groq', apiKey: 'groq-browser-key-0001' },
        },
        { headers: new Headers({ 'x-kavora-default-live': 'false' }) },
      ),
    );
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'error',
          code: 'vision_unsupported',
        }),
      ]),
    );
  });

  it('keeps existing text-only chat working', async () => {
    const upstream = vi.fn<typeof fetch>(async () =>
      sse([{ choices: [{ delta: { content: 'Hello.' } }] }]),
    );
    const events = await drain(
      createChatStream(
        {
          messages: [{ role: 'user', content: 'Hello there, how are you doing today?' }],
          modelId: 'kavora',
          extendedThinking: false,
          providerConfig: { provider: 'openai', apiKey: 'openai-test-key-0001' },
        },
        { fetchImpl: upstream, headers: new Headers() },
      ),
    );
    const body = bodyOf(upstream);
    const messages = body.messages as Array<{ content: unknown }>;
    expect(messages.every((message) => typeof message.content === 'string')).toBe(true);
    expect(events.some((event) => event.type === 'delta')).toBe(true);
  });
});

describe('composer image selection', () => {
  it('accepts PNG attachments through the file input', async () => {
    const onSend = vi.fn(() => true);
    render(
      <ComposerDock
        streaming={false}
        onSend={onSend}
        onStop={vi.fn()}
        extended={false}
        onExtendedChange={vi.fn()}
      />,
    );
    const fileInput = screen.getByLabelText('Context file') as HTMLInputElement;
    expect(fileInput.accept).toMatch(/image\/png/);
    expect(fileInput.accept).toMatch(/image\/jpeg/);
    expect(fileInput.accept).toMatch(/webp/);
    const bytes = Uint8Array.from(Buffer.from(PNG_B64, 'base64'));
    const file = new File([bytes], 'shot.png', { type: 'image/png' });
    fireEvent.change(fileInput, { target: { files: [file] } });
    expect(await screen.findByAltText('shot.png')).toBeInTheDocument();
  });
});
