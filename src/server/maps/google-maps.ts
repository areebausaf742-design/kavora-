import type { LocationIntent } from '@/lib/location-intent';
import { readLocationState, validPlaceId, type LocationState, type MapPlace } from '@/types/location';

type Options = { apiKey?: string; signal?: AbortSignal; fetchImpl?: typeof fetch; onProgress?: (status: 'resolving' | 'routing') => void };
const errors = {
  not_configured: 'Google Maps is not configured yet. A site administrator needs to enable Places and Routes before I can verify this location.',
  provider_error: 'Google Maps could not verify this request right now. Please try again; I won’t substitute a guessed location or distance.',
  no_route: 'Google Maps did not return a route for these places and travel mode. No distance or travel time is available.',
  timeout: 'Google Maps took too long to respond. Please try again; no location or distance was assumed.',
};
export const mapsError = (code: keyof typeof errors): LocationState => ({ status: 'error', code, message: errors[code] });
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

/** Read at most 256 KB; no raw upstream payload or diagnostic is emitted or logged. */
async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) throw new Error('maps_provider');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 256_000) {
        await reader.cancel();
        throw new Error('maps_response_size');
      }
      text += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(text + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}

/** No caching, automatic retries, GPS, or model-generated route metrics. */
export async function lookupGoogleMaps(intent: LocationIntent, options: Options = {}): Promise<LocationState> {
  options.signal?.throwIfAborted();
  if (intent.kind === 'clarification') return { status: 'clarification', message: intent.message };
  const apiKey = (options.apiKey ?? process.env.GOOGLE_MAPS_API_KEY)?.trim();
  if (!apiKey) return mapsError('not_configured');
  const timeout = AbortSignal.timeout(12_000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const fetchImpl = options.fetchImpl ?? fetch;
  const post = async (url: string, fields: string, body: unknown): Promise<unknown> => boundedJson(await fetchImpl(url, {
    method: 'POST', redirect: 'error', cache: 'no-store', signal,
    headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': apiKey, 'X-Goog-FieldMask': fields },
    body: JSON.stringify(body),
  }));
  const search = async (query: string, role: MapPlace['role']): Promise<MapPlace[]> => {
    const response = await post('https://places.googleapis.com/v1/places:searchText', 'places.id,places.displayName,places.formattedAddress', { textQuery: query, pageSize: 3 });
    if (!record(response)) throw new Error('maps_payload');
    if (response.places === undefined) return [];
    if (!Array.isArray(response.places)) throw new Error('maps_payload');
    const places: MapPlace[] = [];
    for (const item of response.places.slice(0, 3)) {
      if (!record(item) || !validPlaceId(item.id) || !record(item.displayName) || typeof item.displayName.text !== 'string' || !item.displayName.text.trim() || item.displayName.text.length > 200 || typeof item.formattedAddress !== 'string' || !item.formattedAddress.trim() || item.formattedAddress.length > 500) throw new Error('maps_payload');
      if (!places.some(p => p.id === item.id)) places.push({ id: item.id, name: item.displayName.text, address: item.formattedAddress, role });
    }
    return places;
  };
  const clarify = (places: MapPlace[], role: string): LocationState => ({ status: 'clarification', places, message: places.length ? `I found more than one ${role}. Please ask again using “Directions from [full starting address] to [full destination address]” so I can calculate the correct route.` : `Google Maps could not identify that ${role}. Please ask again using “Directions from [full starting address] to [full destination address]”.` });
  try {
    options.onProgress?.('resolving');
    if (intent.kind === 'place') {
      const places = await search(intent.query, 'candidate');
      if (places.length !== 1) return { ...clarify(places, 'place'), message: places.length ? 'Which of these places do you mean? Please ask again using “Where is [full place name, city/address]?”' : 'Google Maps found no matching place. Please ask again using “Where is [full place name, city/address]?”' };
      return { status: 'complete', places, checkedAt: new Date().toISOString() };
    }
    const origins = await search(intent.origin, 'origin');
    if (origins.length !== 1) return clarify(origins.map(p => ({ ...p, role: 'candidate' })), 'starting place');
    const destinations = await search(intent.destination, 'destination');
    if (destinations.length !== 1) return clarify(destinations.map(p => ({ ...p, role: 'candidate' })), 'destination');
    const places = [...origins, ...destinations];
    options.onProgress?.('routing');
    const trafficAware = intent.mode === 'DRIVE';
    const response = await post('https://routes.googleapis.com/directions/v2:computeRoutes', 'routes.distanceMeters,routes.duration,fallbackInfo', {
      origin: { placeId: origins[0]!.id }, destination: { placeId: destinations[0]!.id }, travelMode: intent.mode,
      ...(trafficAware ? { routingPreference: 'TRAFFIC_AWARE' } : {}), computeAlternativeRoutes: false,
    });
    if (!record(response)) throw new Error('maps_payload');
    if (response.routes === undefined || (Array.isArray(response.routes) && response.routes.length === 0)) return { ...mapsError('no_route'), places };
    if (!Array.isArray(response.routes) || !record(response.routes[0])) throw new Error('maps_payload');
    const route = response.routes[0];
    const duration = typeof route.duration === 'string' && /^(?:\d+)(?:\.\d+)?s$/.test(route.duration) ? Number(route.duration.slice(0, -1)) : NaN;
    const result = readLocationState({ status: 'complete', places, route: { distanceMeters: route.distanceMeters, durationSeconds: duration, mode: intent.mode, trafficAware: trafficAware && !response.fallbackInfo }, checkedAt: new Date().toISOString() });
    if (!result) throw new Error('maps_payload');
    return result;
  } catch {
    options.signal?.throwIfAborted();
    return mapsError(timeout.aborted ? 'timeout' : 'provider_error');
  }
}
