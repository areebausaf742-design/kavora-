import type { LocationIntent, TravelMode } from '@/lib/location-intent';
import { readLocationState, validPlaceId, type LocationState, type MapPlace } from '@/types/location';

type Options = { signal?: AbortSignal; fetchImpl?: typeof fetch; geocoderUrl?: string; routerUrl?: string; geoapifyApiKey?: string };
type ResolvedPlace = MapPlace & { latitude: number; longitude: number };
const APP_ORIGIN = 'https://kavora-lyart.vercel.app';
const USER_AGENT = 'Kavora/1.0 (+' + APP_ORIGIN + ')';
const GEOCODER_DEFAULT = 'https://photon.komoot.io/api/';
const GEOAPIFY_GEOCODER_DEFAULT = 'https://api.geoapify.com/v1/geocode/search';
const ROUTER_DEFAULT = 'https://routing.openstreetmap.de';
const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256_000;
const CACHE_MAX_ENTRIES = 256;
const GEOCODE_CACHE_TTL_MS = 10 * 60_000;
const EMPTY_GEOCODE_CACHE_TTL_MS = 30_000;
const ROUTE_CACHE_TTL_MS = 5 * 60_000;
const MIN_INTERVAL_MS = process.env.NODE_ENV === 'test' ? 0 : 1_050;

const messages = {
  provider_error: 'OpenStreetMap could not verify this request right now. Please try again; I will not guess a place or distance.',
  no_route: 'The OpenStreetMap routing service did not return a route for these places. No distance or travel time is available.',
  timeout: 'The OpenStreetMap service took too long to respond. Please try again; no location or distance was assumed.',
  unsupported_mode: 'OpenStreetMap routing currently supports driving, walking and cycling here, but not public-transport directions.',
};
export const osmError = (code: keyof typeof messages): LocationState => ({ status: 'error', code, message: messages[code] });
const record = (v: unknown): v is Record<string, unknown> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

type CacheEntry<T> = { value: T; expiresAt: number };
const geocodeCache = new Map<string, CacheEntry<ResolvedPlace[]>>();
const routeCache = new Map<string, CacheEntry<{ distanceMeters: number; durationSeconds: number } | null>>();

function readCache<T>(cache: Map<string, CacheEntry<T>>, key: string): T | undefined {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return undefined;
  }
  // Refresh insertion order so the bounded cache behaves as a small LRU.
  cache.delete(key);
  cache.set(key, entry);
  return entry.value;
}

function writeCache<T>(cache: Map<string, CacheEntry<T>>, key: string, value: T, ttlMs: number): void {
  cache.delete(key);
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
  while (cache.size > CACHE_MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

const imambaraPattern = /\b(?:bada|bara)\s+im{1,2}ambara\b/i;
function normalizePlaceQuery(query: string, cityHint?: string): string {
  const normalized = query.replace(imambaraPattern, 'Bara Imambara').trim();
  const city = cityHint ?? (imambaraPattern.test(query) ? 'Lucknow, Uttar Pradesh, India' : undefined);
  if (city && !/\blucknow\b/i.test(normalized)) return (normalized + ', ' + city).slice(0, 300);
  return normalized.slice(0, 300);
}

async function boundedJson(response: Response): Promise<unknown> {
  if (!response.ok) throw new Error('osm_http_' + response.status);
  if (!response.body) throw new Error('osm_empty_response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0, body = '';
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > MAX_BYTES) { await reader.cancel(); throw new Error('osm_response_size'); }
      body += decoder.decode(part.value, { stream: true });
    }
    return JSON.parse(body + decoder.decode()) as unknown;
  } finally { reader.releaseLock(); }
}

/** Best-effort pacing for public community endpoints within one server process. */
class ProviderGate {
  private tail: Promise<void> = Promise.resolve();
  private lastStartedAt = 0;
  async run<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try {
      const wait = Math.max(0, MIN_INTERVAL_MS - (Date.now() - this.lastStartedAt));
      if (wait > 0) await new Promise<void>((resolve, reject) => {
        const onAbort = () => { clearTimeout(timer); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); };
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, wait);
        if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true });
      });
      signal.throwIfAborted();
      this.lastStartedAt = Date.now();
      return await task();
    } finally { release(); }
  }
}
const geocoderGate = new ProviderGate();
const routerGate = new ProviderGate();

function safeBase(value: string, fallback: string): URL {
  const url = new URL(value || fallback);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw new Error('osm_endpoint');
  return url;
}
function addressOf(p: Record<string, unknown>, fallback: string): string {
  const street = [p.street, p.housenumber].filter((v): v is string => typeof v === 'string' && Boolean(v.trim())).join(' ');
  const parts = [street, p.postcode, p.city ?? p.locality, p.state, p.country]
    .filter((v): v is string => typeof v === 'string' && Boolean(v.trim()));
  return [...new Set(parts.map(v => v.trim()))].join(', ').slice(0, 500) || fallback.slice(0, 500);
}
function parsePlaces(value: unknown, role: MapPlace['role']): ResolvedPlace[] {
  if (!record(value) || !Array.isArray(value.features)) throw new Error('osm_payload');
  const places: ResolvedPlace[] = [];
  for (const feature of value.features.slice(0, 5)) {
    if (!record(feature) || !record(feature.properties) || !record(feature.geometry)) continue;
    const p = feature.properties, coordinates = feature.geometry.coordinates;
    if (!Array.isArray(coordinates) || !finite(coordinates[0]) || !finite(coordinates[1])) continue;
    const longitude = coordinates[0], latitude = coordinates[1];
    if (longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) continue;
    const osmId = p.osm_id;
    if (!(typeof osmId === 'number' || (typeof osmId === 'string' && /^\d+$/.test(osmId)))) continue;
    const type = typeof p.osm_type === 'string' ? p.osm_type.toUpperCase() : '';
    const prefix = type === 'N' || type === 'NODE' ? 'N' : type === 'W' || type === 'WAY' ? 'W' : type === 'R' || type === 'RELATION' ? 'R' : '';
    const id = prefix + '_' + osmId;
    if (!prefix || !validPlaceId(id) || places.some(place => place.id === id)) continue;
    const label = typeof p.label === 'string' ? p.label.trim() : '';
    const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : label.split(',')[0]?.trim();
    if (!name) continue;
    places.push({ id, name: name.slice(0, 200), address: addressOf(p, label || name), role, latitude, longitude });
  }
  return places;
}

function numeric(value: unknown): number | undefined {
  if (finite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** Geoapify is an optional OSM-data geocoder; its free API key is kept server-side. */
function parseGeoapifyPlaces(value: unknown, role: MapPlace['role']): ResolvedPlace[] {
  if (!record(value) || !Array.isArray(value.results)) throw new Error('osm_payload');
  const places: ResolvedPlace[] = [];
  for (const item of value.results.slice(0, 5)) {
    if (!record(item) || !record(item.datasource) || item.datasource.sourcename !== 'openstreetmap') continue;
    const longitude = numeric(item.lon), latitude = numeric(item.lat);
    if (longitude === undefined || latitude === undefined || longitude < -180 || longitude > 180 || latitude < -90 || latitude > 90) continue;
    const placeId = typeof item.place_id === 'string' ? item.place_id.trim() : '';
    const id = 'G_' + placeId;
    if (!placeId || !validPlaceId(id) || places.some(place => place.id === id)) continue;
    const formatted = typeof item.formatted === 'string' ? item.formatted.trim() : '';
    const addressLine = typeof item.address_line1 === 'string' ? item.address_line1.trim() : '';
    const name = typeof item.name === 'string' && item.name.trim()
      ? item.name.trim()
      : addressLine || formatted.split(',')[0]?.trim();
    if (!name) continue;
    const address = formatted || addressOf(item, name);
    places.push({ id, name: name.slice(0, 200), address: address.slice(0, 500), role, latitude, longitude });
  }
  return places;
}
function clarify(places: ResolvedPlace[], role: string, geocoderProvider: 'photon' | 'geoapify'): LocationState {
  if (!places.length) return { status: 'clarification', message: 'OpenStreetMap could not identify that ' + role + '. Please include its city or full address.' };
  const choices = places.slice(0, 3).map(p => p.name + ' (' + p.address.slice(0, 100) + ')');
  return { status: 'clarification', places, geocoderProvider, message: ('I found more than one possible ' + role + ': ' + choices.join('; ') + '. Which one do you mean? Please include the city or full address.').slice(0, 580) };
}
async function geocode(query: string, role: MapPlace['role'], options: { fetchImpl: typeof fetch; signal: AbortSignal; baseUrl: URL; provider: 'photon' | 'geoapify'; apiKey?: string }): Promise<ResolvedPlace[]> {
  const cacheKey = options.provider + ':' + role + ':' + query.toLocaleLowerCase('en-US');
  const cached = readCache(geocodeCache, cacheKey);
  if (cached) return cached;
  if (options.provider === 'geoapify' && !options.apiKey) throw new Error('osm_config');
  const url = new URL(options.baseUrl.href);
  if (options.provider === 'geoapify') {
    url.searchParams.set('text', query);
    url.searchParams.set('format', 'json');
    url.searchParams.set('apiKey', options.apiKey!);
  } else {
    url.searchParams.set('q', query);
  }
  url.searchParams.set('limit', '3');
  url.searchParams.set('lang', 'en');
  if (/\bIndia\b/i.test(query)) url.searchParams.set('filter', 'countrycode:in');
  return geocoderGate.run(options.signal, async () => {
    const response = await options.fetchImpl(url, {
      method: 'GET', redirect: 'error', cache: 'no-store', signal: options.signal,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, Referer: APP_ORIGIN },
    });
    const payload = await boundedJson(response);
    const places = options.provider === 'geoapify' ? parseGeoapifyPlaces(payload, role) : parsePlaces(payload, role);
    writeCache(geocodeCache, cacheKey, places, places.length ? GEOCODE_CACHE_TTL_MS : EMPTY_GEOCODE_CACHE_TTL_MS);
    return places;
  });
}
async function getRoute(origin: ResolvedPlace, destination: ResolvedPlace, mode: Exclude<TravelMode, 'TRANSIT'>, options: { fetchImpl: typeof fetch; signal: AbortSignal; baseUrl: URL }): Promise<{ distanceMeters: number; durationSeconds: number } | null> {
  const profile = mode === 'DRIVE' ? 'car' : mode === 'BICYCLE' ? 'bike' : 'foot';
  const coords = origin.longitude + ',' + origin.latitude + ';' + destination.longitude + ',' + destination.latitude;
  const cacheKey = mode + ':' + origin.id + ':' + destination.id + ':' + coords;
  const cached = readCache(routeCache, cacheKey);
  if (cached !== undefined) return cached;
  const path = options.baseUrl.pathname.replace(/\/$/, '') + '/routed-' + profile + '/route/v1/driving/' + coords;
  const url = new URL(path, options.baseUrl.origin);
  url.searchParams.set('overview', 'false');
  url.searchParams.set('steps', 'false');
  url.searchParams.set('alternatives', 'false');
  return routerGate.run(options.signal, async () => {
    const response = await options.fetchImpl(url, {
      method: 'GET', redirect: 'error', cache: 'no-store', signal: options.signal,
      headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, Referer: APP_ORIGIN },
    });
    const payload = await boundedJson(response);
    if (!record(payload) || payload.code === 'NoRoute' || payload.code === 'NoSegment') {
      writeCache(routeCache, cacheKey, null, EMPTY_GEOCODE_CACHE_TTL_MS);
      return null;
    }
    if (payload.code !== 'Ok' || !Array.isArray(payload.routes) || !record(payload.routes[0])) throw new Error('osm_route_payload');
    const first = payload.routes[0];
    if (!finite(first.distance) || !finite(first.duration) || first.distance < 0 || first.duration < 0) throw new Error('osm_route_metrics');
    const metrics = { distanceMeters: first.distance, durationSeconds: first.duration };
    writeCache(routeCache, cacheKey, metrics, ROUTE_CACHE_TTL_MS);
    return metrics;
  });
}

/** Provider-derived results only: no AI-invented coordinates, distances, or durations. */
export async function lookupOpenStreetMap(intent: LocationIntent, options: Options = {}): Promise<LocationState> {
  options.signal?.throwIfAborted();
  if (intent.kind === 'clarification') return { status: 'clarification', message: intent.message };
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const fetchImpl = options.fetchImpl ?? fetch;
  const startedAt = Date.now();
  let stage: 'geocoder' | 'router' = 'geocoder';
  let geocoderProvider: 'photon' | 'geoapify' = 'photon';
  try {
    const customGeocoderUrl = options.geocoderUrl ?? process.env.KAVORA_OSM_GEOCODER_URL;
    const geoapifyApiKey = (options.geoapifyApiKey ?? process.env.GEOAPIFY_API_KEY)?.trim();
    // Prefer the managed OSM-data geocoder when configured. Explicit Photon
    // overrides remain authoritative for self-hosted/community deployments.
    geocoderProvider = geoapifyApiKey && !customGeocoderUrl ? 'geoapify' : 'photon';
    const geocoder = safeBase(
      geocoderProvider === 'geoapify' ? GEOAPIFY_GEOCODER_DEFAULT : customGeocoderUrl ?? GEOCODER_DEFAULT,
      GEOCODER_DEFAULT,
    );
    const router = safeBase(options.routerUrl ?? process.env.KAVORA_OSM_ROUTER_URL ?? ROUTER_DEFAULT, ROUTER_DEFAULT);
    const geocodeOptions = { fetchImpl, signal, baseUrl: geocoder, provider: geocoderProvider, apiKey: geoapifyApiKey };
    if (intent.kind === 'place') {
      const query = normalizePlaceQuery(intent.query);
      const places = await geocode(query, 'candidate', geocodeOptions);
      if (places.length !== 1) return clarify(places, 'place', geocoderProvider);
      const candidate = places[0]!;
      const place: MapPlace = { id: candidate.id, name: candidate.name, address: candidate.address, role: candidate.role };
      return { status: 'complete', places: [place], geocoderProvider, checkedAt: new Date().toISOString() };
    }
    if (intent.mode === 'TRANSIT') return osmError('unsupported_mode');
    // Bada/Bara Imambara is the well-known Lucknow landmark. Canonicalize
    // common spellings and use that strong city hint to disambiguate nearby
    // names such as Lulu Mall without silently selecting a global match.
    const hasLucknowImambara = imambaraPattern.test(intent.origin) || imambaraPattern.test(intent.destination);
    const cityHint = hasLucknowImambara ? 'Lucknow, Uttar Pradesh, India' : undefined;
    const originQuery = normalizePlaceQuery(intent.origin, cityHint);
    const destinationQuery = normalizePlaceQuery(intent.destination, cityHint);
    const origins = await geocode(originQuery, 'origin', geocodeOptions);
    if (origins.length !== 1) return clarify(origins, 'starting place', geocoderProvider);
    const destinations = await geocode(destinationQuery, 'destination', geocodeOptions);
    if (destinations.length !== 1) return clarify(destinations, 'destination', geocoderProvider);
    const places = [origins[0]!, destinations[0]!];
    stage = 'router';
    const metrics = await getRoute(places[0]!, places[1]!, intent.mode, { fetchImpl, signal, baseUrl: router });
    if (!metrics) return { ...osmError('no_route'), places, geocoderProvider };
    const state = readLocationState({
      status: 'complete',
      places,
      geocoderProvider,
      route: { ...metrics, mode: intent.mode, trafficAware: false },
      checkedAt: new Date().toISOString(),
    });
    if (!state) throw new Error('osm_invalid_result');
    return state;
  } catch (error) {
    options.signal?.throwIfAborted();
    const timedOut = timeout.aborted || (error instanceof Error && error.name === 'TimeoutError');
    // Never log prompts, place names, or coordinates. The stage and duration are
    // enough to distinguish Photon failures from routing failures in production.
    const failureMessage = error instanceof Error ? error.message : '';
    const httpStatus = /^osm_http_(\d{3})$/.exec(failureMessage)?.[1];
    console.warn('[maps] OSM lookup failed', {
      stage,
      provider: stage === 'geocoder' ? geocoderProvider : 'osrm',
      failure: timedOut ? 'timeout' : /^(?:osm_[a-z_]+|osm_http_\d{3})$/.test(failureMessage) ? failureMessage : error instanceof TypeError ? 'network' : 'unexpected',
      ...(httpStatus ? { httpStatus: Number(httpStatus) } : {}),
      elapsedMs: Date.now() - startedAt,
    });
    return osmError(timedOut ? 'timeout' : 'provider_error');
  }
}