import { afterEach, describe, expect, it, vi } from 'vitest';
import { createLocationResponse } from '@/server/maps/chat';
import type { ChatStreamEvent } from '@/lib/ai/types';

const options = () => ({ request: new Request('https://kavora.example/api/chat'), headers: new Headers({ 'Content-Type': 'text/event-stream' }), clientKey: 'osm-test-' + Math.random(), privateChat: false, allowProviders: true });
const readFrames = async (response: Response): Promise<ChatStreamEvent[]> => (await response.text()).trim().split('\n\n').map(line => JSON.parse(line.slice(6)) as ChatStreamEvent);
const photon = () => new Response(JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', geometry: { type: 'Point', coordinates: [80.95, 26.85] }, properties: { osm_id: 123, osm_type: 'N', name: 'Lulu Mall', city: 'Lucknow', state: 'Uttar Pradesh', country: 'India', label: 'Lulu Mall, Lucknow, Uttar Pradesh, India' } }] }));
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('backend-only location chat', () => {
  it('uses actual blank-line boundaries between SSE events', async () => {
    const response = await createLocationResponse(
      { kind: 'place', query: 'Private address' },
      { ...options(), privateChat: true },
    );
    const body = await response.text();
    const frames = body.trim().split('\n\n');
    expect(frames).toHaveLength(2);
    expect(frames.map(frame => JSON.parse(frame.slice(6)))).toMatchObject([
      { type: 'delta', content: expect.stringContaining('Private chat') },
      { type: 'done' },
    ]);
    expect(body).not.toContain('\\n\\n');
  });

  it('never sends Private chat content to an external map provider', async () => {
    const fetchImpl = vi.fn(); vi.stubGlobal('fetch', fetchImpl);
    const events = await readFrames(await createLocationResponse({ kind: 'place', query: 'Private address' }, { ...options(), privateChat: true }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'delta', content: expect.stringContaining('Private chat') });
    expect(events.some(event => event.type === 'location')).toBe(false);
    expect(JSON.stringify(events)).not.toContain('Private address');
  });
  it('streams normal assistant text only, with OSM attribution and no map/progress events', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', ''); vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(photon()));
    const events = await readFrames(await createLocationResponse({ kind: 'place', query: 'Lulu Mall Lucknow' }, options()));
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'delta', content: expect.stringContaining('Lulu Mall') });
    expect((events[0] as Extract<ChatStreamEvent, { type: 'delta' }>).content).toContain('© OpenStreetMap contributors');
    expect(events[1]).toEqual({ type: 'done' });
    expect(events.some(event => event.type === 'location' || event.type === 'tool_start')).toBe(false);
  });
  it('credits Geoapify and OpenStreetMap when the managed OSM geocoder is active', async () => {
    vi.stubEnv('UPSTASH_REDIS_REST_URL', ''); vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', '');
    vi.stubEnv('GEOAPIFY_API_KEY', 'test-server-key');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ results: [{
      place_id: 'geoapify-osm-test-place', datasource: { sourcename: 'openstreetmap' },
      name: 'Lulu Mall', lon: 80.95, lat: 26.85,
      formatted: 'Lulu Mall, Lucknow, Uttar Pradesh, India',
    }] }))));
    const events = await readFrames(await createLocationResponse({ kind: 'place', query: 'Lulu Mall Lucknow, India' }, options()));
    const content = (events[0] as Extract<ChatStreamEvent, { type: 'delta' }>).content;
    expect(content).toContain('Powered by [Geoapify](https://www.geoapify.com/)');
    expect(content).toContain('© OpenStreetMap contributors');
    expect(JSON.stringify(events)).not.toContain('test-server-key');
  });
  it('respects the server-provider kill switch', async () => {
    const fetchImpl = vi.fn(); vi.stubGlobal('fetch', fetchImpl);
    const events = await readFrames(await createLocationResponse({ kind: 'place', query: 'Lucknow' }, { ...options(), allowProviders: false }));
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(events[0]).toMatchObject({ type: 'delta', content: expect.stringContaining('disabled') });
  });
});
