import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocationResponse } from '@/server/maps/chat';
import type { ChatStreamEvent } from '@/lib/ai/types';

const requestOptions = () => ({ request: new Request('https://kavora.example/api/chat'), headers: new Headers({ 'Content-Type': 'text/event-stream' }), clientKey: `maps-test-${Math.random()}`, privateChat: false, allowProviders: true });
const frames = async (response: Response): Promise<ChatStreamEvent[]> => (await response.text()).trim().split('\n\n').map(line => JSON.parse(line.slice(6)) as ChatStreamEvent);
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('Maps chat stream', () => {
  it('never sends Private chat content to Google or claims a connection', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'synthetic-server-key');
    const fetchImpl = vi.fn();
    vi.stubGlobal('fetch', fetchImpl);
    const events = await frames(await createLocationResponse({ kind: 'place', query: 'Private address' }, { ...requestOptions(), privateChat: true }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(events[0]).toMatchObject({ type: 'location', state: { status: 'error', code: 'private_chat' } });
    expect(JSON.stringify(events)).not.toContain('Private address');
  });
  it('reports missing configuration without fake connection progress', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', '');
    const events = await frames(await createLocationResponse({ kind: 'place', query: 'Lucknow' }, requestOptions()));
    expect(events[0]).toMatchObject({ type: 'location', state: { status: 'error', code: 'not_configured' } });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
  it('streams real start before the provider result, then the answer and done', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', 'synthetic-server-key');
    vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ places: [{ id: 'canonical-id', displayName: { text: 'A place' }, formattedAddress: 'A full address' }] }))));
    const events = await frames(await createLocationResponse({ kind: 'place', query: 'A place' }, requestOptions()));
    expect(events[0]).toEqual({ type: 'location', state: { status: 'connecting' } });
    expect(events[1]).toEqual({ type: 'location', state: { status: 'resolving' } });
    expect(events[2]).toMatchObject({ type: 'location', state: { status: 'complete', places: [{ id: 'canonical-id' }] } });
    expect(events[3]).toMatchObject({ type: 'delta' });
    expect(events[4]).toEqual({ type: 'done' });
    expect(JSON.stringify(events)).not.toContain('synthetic-server-key');
  });
});

it('flushes connecting while Google is pending, and aborts on disconnect', async () => {
  vi.stubEnv('GOOGLE_MAPS_API_KEY', 'synthetic-server-key');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', '');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
  let providerSignal: AbortSignal | undefined;
  vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
    providerSignal = init.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) => {
      providerSignal!.addEventListener('abort', () => reject(new DOMException('Stopped', 'AbortError')), { once: true });
    });
  }));
  const response = await createLocationResponse({ kind: 'place', query: 'A place' }, requestOptions());
  const reader = response.body!.getReader();
  const first = await reader.read();
  expect(new TextDecoder().decode(first.value)).toContain('"status":"connecting"');
  expect(providerSignal).toBeDefined();
  expect(providerSignal!.aborted).toBe(false);
  await reader.cancel();
  expect(providerSignal!.aborted).toBe(true);
});
