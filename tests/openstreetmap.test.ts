import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectLocationIntent } from '@/lib/location-intent';
import { lookupOpenStreetMap } from '@/server/maps/openstreetmap';

const feature = (id: number, name: string, lon = 80.95, lat = 26.85) => ({
  type: 'Feature', geometry: { type: 'Point', coordinates: [lon, lat] },
  properties: { osm_id: id, osm_type: 'N', name, street: 'Shaheed Path', city: 'Lucknow', state: 'Uttar Pradesh', country: 'India', label: name + ', Lucknow, Uttar Pradesh, India' },
});
const geojson = (...features: unknown[]) => new Response(JSON.stringify({ type: 'FeatureCollection', features }));
const json = (body: unknown) => new Response(JSON.stringify(body));
const message = (content: string) => ({ role: 'user' as const, content });
afterEach(() => vi.unstubAllEnvs());

describe('location intent', () => {
  it('carries a city follow-up into the previous route request', () => {
    expect(detectLocationIntent([message('Distance between Paarth and Lulu Mall'), { role: 'assistant', content: 'Which city?' }, message('In Lucknow')])).toMatchObject({ kind: 'route', origin: 'Paarth, Lucknow', destination: 'Lulu Mall, Lucknow' });
  });
  it('recognizes car-distance requests with a trailing vehicle qualifier and common Imambara spelling', () => {
    expect(detectLocationIntent([message('Tell me the distance between lulu mall and bada immambara with car')])).toEqual({
      kind: 'route', origin: 'lulu mall', destination: 'bada immambara', mode: 'DRIVE',
    });
  });
  it('recognizes the exact bare Lulu Mall to Bada Imambara distance prompt', () => {
    expect(detectLocationIntent([message('Tell me the distance between lulu mall and bada immambara.')])).toEqual({
      kind: 'route', origin: 'lulu mall', destination: 'bada immambara', mode: 'DRIVE',
    });
  });
  it('extracts walking directions and does not assume current location', () => {
    expect(detectLocationIntent([message('Walking directions from A to B')])).toMatchObject({ kind: 'route', mode: 'WALK' });
    expect(detectLocationIntent([message('Directions to Lulu Mall')])).toMatchObject({ kind: 'clarification' });
    expect(detectLocationIntent([message('Distance from me to Lulu Mall')])).toMatchObject({ kind: 'clarification' });
  });
  it('does not intercept coding, maths, or ordinary questions', () => {
    expect(detectLocationIntent([message('Write code for directions from A to B')])).toBeNull();
    expect(detectLocationIntent([message('Calculate the distance between two vectors')])).toBeNull();
    expect(detectLocationIntent([message('Where is the bug in this function?')])).toBeNull();
    expect(detectLocationIntent([message('Find Lulu Mall Lucknow on OpenStreetMap')])).toMatchObject({ kind: 'place', query: 'Lulu Mall Lucknow' });
  });
});

describe('OpenStreetMap adapter', () => {
  it('geocodes without a Google key and uses canonical OSM IDs', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(geojson(feature(123, 'Lulu Mall')));
    const result = await lookupOpenStreetMap({ kind: 'place', query: 'Lulu Mall Lucknow' }, { fetchImpl });
    expect(result).toMatchObject({ status: 'complete', places: [{ id: 'N_123', name: 'Lulu Mall', address: 'Shaheed Path, Lucknow, Uttar Pradesh, India' }] });
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('https://photon.komoot.io/api/?');
    expect(fetchImpl.mock.calls[0]![1].headers).toMatchObject({ 'User-Agent': expect.stringContaining('Kavora') });
  });

  it('uses the configured Geoapify OSM geocoder and accepts only OSM-sourced results', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({
      results: [
        {
          place_id: '5194bdd3571f9c5ec0591fdef5f61ea04740f00102f90188669f1000000000c00203',
          datasource: { sourcename: 'openstreetmap' },
          name: 'Lulu Mall', street: 'Shaheed Path', city: 'Lucknow', state: 'Uttar Pradesh', country: 'India',
          lon: '80.95', lat: '26.85', formatted: 'Lulu Mall, Shaheed Path, Lucknow, Uttar Pradesh, India',
          rank: { confidence: 0.95 },
        },
        {
          place_id: 'external-record', datasource: { sourcename: 'other-source' },
          name: 'Not OSM', lon: 80.96, lat: 26.86, formatted: 'Not OSM',
        },
      ],
    }));
    const result = await lookupOpenStreetMap({ kind: 'place', query: 'Lulu Mall, Lucknow, India' }, { fetchImpl, geoapifyApiKey: 'test-key' });
    expect(result).toMatchObject({ status: 'complete', places: [{ id: 'G_5194bdd3571f9c5ec0591fdef5f61ea04740f00102f90188669f1000000000c00203', name: 'Lulu Mall', address: 'Lulu Mall, Shaheed Path, Lucknow, Uttar Pradesh, India' }] });
    const requestUrl = new URL(String(fetchImpl.mock.calls[0]![0]));
    expect(requestUrl.origin + requestUrl.pathname).toBe('https://api.geoapify.com/v1/geocode/search');
    expect(requestUrl.searchParams.get('text')).toBe('Lulu Mall, Lucknow, India');
    expect(requestUrl.searchParams.get('apiKey')).toBe('test-key');
    expect(requestUrl.searchParams.get('filter')).toBe('countrycode:in');
  });

  it('uses Geoapify for both route endpoints while keeping OSRM for routing', async () => {
    const geoResult = (id: string, name: string, lon: number, lat: number) => json({ results: [{
      place_id: id, datasource: { sourcename: 'openstreetmap' }, name, lon, lat,
      formatted: name + ', Lucknow, Uttar Pradesh, India', rank: { confidence: 0.95 },
    }] });
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(geoResult('origin-id', 'Lulu Mall', 80.95, 26.85))
      .mockResolvedValueOnce(geoResult('destination-id', 'Bara Imambara', 80.91, 26.87))
      .mockResolvedValueOnce(json({ code: 'Ok', routes: [{ distance: 6500, duration: 900 }] }));
    const result = await lookupOpenStreetMap({ kind: 'route', origin: 'lulu mall', destination: 'bada immambara', mode: 'DRIVE' }, { fetchImpl, geoapifyApiKey: 'test-key' });
    expect(result).toMatchObject({ status: 'complete', route: { distanceMeters: 6500, durationSeconds: 900 } });
    expect(String(fetchImpl.mock.calls[0]![0])).toContain('https://api.geoapify.com/v1/geocode/search?');
    expect(new URL(String(fetchImpl.mock.calls[1]![0])).searchParams.get('text')).toBe('Bara Imambara, Lucknow, Uttar Pradesh, India');
    expect(String(fetchImpl.mock.calls[2]![0])).toContain('/routed-car/route/v1/driving/');
  });

  it('normalizes the Imambara spelling and uses Lucknow context for both ends of the route', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(geojson(feature(31, 'Lulu Mall')))
      .mockResolvedValueOnce(geojson(feature(32, 'Bara Imambara', 80.91, 26.87)))
      .mockResolvedValueOnce(json({ code: 'Ok', routes: [{ distance: 6500, duration: 900 }] }));
    const result = await lookupOpenStreetMap({ kind: 'route', origin: 'lulu mall', destination: 'bada immambara', mode: 'DRIVE' }, { fetchImpl });
    expect(result).toMatchObject({ status: 'complete', route: { distanceMeters: 6500, durationSeconds: 900 } });
    expect(new URL(String(fetchImpl.mock.calls[0]![0])).searchParams.get('q')?.toLowerCase()).toBe('lulu mall, lucknow, uttar pradesh, india');
    expect(new URL(String(fetchImpl.mock.calls[1]![0])).searchParams.get('q')).toBe('Bara Imambara, Lucknow, Uttar Pradesh, India');
  });
  it('reuses successful geocoding and route results for repeated prompts', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(geojson(feature(91, 'Cache Origin')))
      .mockResolvedValueOnce(geojson(feature(92, 'Cache Destination', 80.99, 26.82)))
      .mockResolvedValueOnce(json({ code: 'Ok', routes: [{ distance: 2100, duration: 300 }] }));
    const intent = { kind: 'route' as const, origin: 'Cache Origin Unique', destination: 'Cache Destination Unique', mode: 'DRIVE' as const };
    const first = await lookupOpenStreetMap(intent, { fetchImpl });
    const second = await lookupOpenStreetMap(intent, { fetchImpl });
    expect(first).toMatchObject({ status: 'complete', route: { distanceMeters: 2100 } });
    expect(second).toMatchObject({ status: 'complete', route: { distanceMeters: 2100 } });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });
  it('asks for clarification instead of taking the first ambiguous match', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(geojson(feature(1, 'Lulu Mall'), feature(2, 'Lulu Hypermarket')));
    expect(await lookupOpenStreetMap({ kind: 'place', query: 'Lulu Mall' }, { fetchImpl })).toMatchObject({ status: 'clarification', places: [{ id: 'N_1' }, { id: 'N_2' }] });
  });
  it('uses provider route metrics and car/bike/foot profiles', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(geojson(feature(10, 'Paarth Aadyant')))
      .mockResolvedValueOnce(geojson(feature(20, 'Lulu Mall', 80.99, 26.82)))
      .mockResolvedValueOnce(json({ code: 'Ok', routes: [{ distance: 4900, duration: 540 }] }));
    const result = await lookupOpenStreetMap({ kind: 'route', origin: 'Paarth Aadyant Lucknow', destination: 'Lulu Mall Lucknow', mode: 'DRIVE' }, { fetchImpl });
    expect(result).toMatchObject({ status: 'complete', route: { distanceMeters: 4900, durationSeconds: 540, trafficAware: false } });
    expect(String(fetchImpl.mock.calls[2]![0])).toContain('/routed-car/route/v1/driving/');
    expect(String(fetchImpl.mock.calls[2]![0])).toContain('80.95,26.85;80.99,26.82');
  });
  it('does not invent transit routes or metrics after provider failures', async () => {
    const transit = vi.fn();
    expect(await lookupOpenStreetMap({ kind: 'route', origin: 'A', destination: 'B', mode: 'TRANSIT' }, { fetchImpl: transit })).toMatchObject({ status: 'error', code: 'unsupported_mode' });
    expect(transit).not.toHaveBeenCalled();
    // Use a unique query so this failure-path assertion cannot reuse the
    // successful/ambiguous geocoding cache populated by earlier tests.
    const failed = await lookupOpenStreetMap({ kind: 'place', query: 'Unique Provider Failure Fixture' }, { fetchImpl: vi.fn().mockResolvedValue(new Response('upstream detail', { status: 503 })) });
    expect(failed).toMatchObject({ status: 'error', code: 'provider_error' });
    expect(JSON.stringify(failed)).not.toContain('upstream detail');
  });
  it('honors caller cancellation and rejects non-HTTPS endpoint overrides', async () => {
    const controller = new AbortController(); controller.abort();
    const fetchImpl = vi.fn();
    await expect(lookupOpenStreetMap({ kind: 'place', query: 'Lucknow' }, { fetchImpl, signal: controller.signal })).rejects.toBeDefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(await lookupOpenStreetMap({ kind: 'place', query: 'Lucknow' }, { fetchImpl, geocoderUrl: 'http://photon.komoot.io/api/' })).toMatchObject({ status: 'error', code: 'provider_error' });
  });
});
