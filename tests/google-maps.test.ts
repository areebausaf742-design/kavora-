import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectLocationIntent } from '@/lib/location-intent';
import { lookupGoogleMaps } from '@/server/maps/google-maps';

const message = (content: string) => ({ role: 'user' as const, content });
const place = (id: string, name: string) => ({ id, displayName: { text: name }, formattedAddress: `${name}, Lucknow`, location: { latitude: 26.8, longitude: 80.9 } });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
afterEach(() => vi.unstubAllEnvs());

describe('location intent', () => {
  it('carries an explicit city follow-up into the previous distance request', () => {
    expect(detectLocationIntent([message('Distance between parth and lulu mall'), { role: 'assistant', content: 'Which city?' }, message('In Lucknow')])).toMatchObject({ kind: 'route', origin: 'parth, Lucknow', destination: 'lulu mall, Lucknow', mode: 'DRIVE' });
  });
  it('extracts walking directions without adding traffic', () => {
    expect(detectLocationIntent([message('Walking directions from A to B')])).toMatchObject({ kind: 'route', origin: 'A', destination: 'B', mode: 'WALK' });
  });
  it('asks for an origin instead of assuming the current location', () => {
    expect(detectLocationIntent([message('Directions to Lulu Mall')])).toMatchObject({ kind: 'clarification' });
    expect(detectLocationIntent([message('Distance from me to Lulu Mall')])).toMatchObject({ kind: 'clarification' });
  });
  it('does not intercept implementation or mathematical questions', () => {
    expect(detectLocationIntent([message('Write code for directions from A to B')])).toBeNull();
    expect(detectLocationIntent([message('Calculate the distance between two vectors')])).toBeNull();
  });
});

describe('Google Maps adapter', () => {
  it('does not call a provider without configured credentials', async () => {
    vi.stubEnv('GOOGLE_MAPS_API_KEY', '');
    const fetchImpl = vi.fn();
    const result = await lookupGoogleMaps({ kind: 'place', query: 'Lulu Mall Lucknow' }, { fetchImpl });
    expect(result).toMatchObject({ status: 'error', code: 'not_configured' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
  it('uses canonical IDs and only provider-returned route metrics', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ places: [place('origin-id', 'Paarth Aadyant')] })).mockResolvedValueOnce(json({ places: [place('destination-id', 'Lulu Mall')] })).mockResolvedValueOnce(json({ routes: [{ distanceMeters: 4900, duration: '540s' }] }));
    const result = await lookupGoogleMaps({ kind: 'route', origin: 'Paarth Aadyant Lucknow', destination: 'Lulu Mall Lucknow', mode: 'DRIVE' }, { apiKey: 'synthetic-key', fetchImpl });
    expect(result).toMatchObject({ status: 'complete', route: { distanceMeters: 4900, durationSeconds: 540, mode: 'DRIVE' } });
    const body = JSON.parse(fetchImpl.mock.calls[2]![1].body);
    expect(body.origin).toEqual({ placeId: 'origin-id' });
    expect(body.destination).toEqual({ placeId: 'destination-id' });
    expect(body.routingPreference).toBe('TRAFFIC_AWARE');
    expect(JSON.stringify(result)).not.toContain('synthetic-key');
  });
  it('does not route when the starting place is ambiguous', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ places: [place('a', 'Paarth Aadyant'), place('b', 'Paarth Arka')] }));
    const result = await lookupGoogleMaps({ kind: 'route', origin: 'Parth Lucknow', destination: 'Lulu Mall', mode: 'DRIVE' }, { apiKey: 'synthetic-key', fetchImpl });
    expect(result).toMatchObject({ status: 'clarification' });
    expect(result.route).toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it('never substitutes guessed metrics on provider failure or no route', async () => {
    const failed = await lookupGoogleMaps({ kind: 'place', query: 'Lulu Mall' }, { apiKey: 'synthetic-key', fetchImpl: vi.fn().mockResolvedValue(new Response('sensitive upstream error', { status: 403 })) });
    expect(failed).toMatchObject({ status: 'error' });
    expect(JSON.stringify(failed)).not.toContain('sensitive upstream error');
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ places: [place('a', 'A')] })).mockResolvedValueOnce(json({ places: [place('b', 'B')] })).mockResolvedValueOnce(json({ routes: [] }));
    const result = await lookupGoogleMaps({ kind: 'route', origin: 'A', destination: 'B', mode: 'WALK' }, { apiKey: 'synthetic-key', fetchImpl });
    expect(result).toMatchObject({ status: 'error', code: 'no_route' });
    expect(result.route).toBeUndefined();
    expect(JSON.parse(fetchImpl.mock.calls[2]![1].body)).not.toHaveProperty('routingPreference');
  });
  it('cancels the provider lookup when the user stops', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchImpl = vi.fn();
    await expect(lookupGoogleMaps({ kind: 'place', query: 'Lucknow' }, { apiKey: 'synthetic-key', fetchImpl, signal: controller.signal })).rejects.toBeDefined();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('Maps intent boundaries', () => {
  it('does not send ordinary where-is questions to Google', () => {
    expect(detectLocationIntent([message('Where is the bug in this function?')])).toBeNull();
    expect(detectLocationIntent([message('Where is my passport?')])).toBeNull();
    expect(detectLocationIntent([message('Where is the settings button?')])).toBeNull();
    expect(detectLocationIntent([message('Where is Lulu Mall Lucknow?')])).toEqual({ kind: 'place', query: 'Lulu Mall Lucknow' });
  });
  it('does not take a travel mode from a place name', () => {
    expect(detectLocationIntent([message('Driving directions from Walk of Fame to Griffith Observatory')])).toMatchObject({ kind: 'route', mode: 'DRIVE' });
  });
  it('requires an explicit full route rather than interpreting an arbitrary reply as an address', () => {
    expect(detectLocationIntent([message('Directions to Lulu Mall Lucknow'), { role: 'assistant', content: 'Please give the full route.' }, message('Paarth Aadyant, Lucknow')])).toBeNull();
    expect(detectLocationIntent([message('Directions from Paarth Aadyant, Lucknow to Lulu Mall Lucknow')])).toMatchObject({ kind: 'route', origin: 'Paarth Aadyant, Lucknow', destination: 'Lulu Mall Lucknow' });
  });
  it('does not label a provider traffic fallback as traffic-aware', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(json({ places: [place('a', 'A')] })).mockResolvedValueOnce(json({ places: [place('b', 'B')] })).mockResolvedValueOnce(json({ fallbackInfo: { routingMode: 'TRAFFIC_UNAWARE' }, routes: [{ distanceMeters: 4900, duration: '540s' }] }));
    expect(await lookupGoogleMaps({ kind: 'route', origin: 'A', destination: 'B', mode: 'DRIVE' }, { apiKey: 'synthetic-key', fetchImpl })).toMatchObject({ status: 'complete', route: { trafficAware: false } });
  });
});

it('does not turn an unrelated clarification reply into an address', () => {
  expect(detectLocationIntent([message('Directions to Lulu Mall Lucknow'), message('Tell me a joke')])).toBeNull();
});

it('does not send mathematical endpoints or unrelated sensitive follow-ups to Maps', () => {
  expect(detectLocationIntent([message('Calculate the distance between 2 and 7')])).toBeNull();
  expect(detectLocationIntent([message('Directions to Lulu Mall'), { role: 'assistant', content: 'What is your starting place or full address?' }, message('Summarize my hospital discharge notes')])).toBeNull();
  expect(detectLocationIntent([message('Directions to Lulu Mall'), message('Paarth Aadyant, Lucknow')])).toBeNull();
});

it('does not reinterpret personal follow-up questions or non-place destinations as map addresses', () => {
  expect(detectLocationIntent([message('Directions to my passport')])).toBeNull();
  expect(detectLocationIntent([message('Directions to Lulu Mall'), { role: 'assistant', content: 'What is your starting place?' }, message('Where is my hospital test result?')])).toBeNull();
});
