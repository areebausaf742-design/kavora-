import type { TravelMode } from '@/lib/location-intent';

export type MapPlace = { id: string; name: string; address: string; role: 'origin' | 'destination' | 'candidate' };
export type MapRoute = { distanceMeters: number; durationSeconds: number; mode: TravelMode; trafficAware: boolean };
export type LocationState = {
  status: 'connecting' | 'resolving' | 'routing' | 'complete' | 'clarification' | 'error';
  message?: string;
  code?: string;
  places?: MapPlace[];
  route?: MapRoute;
  checkedAt?: string;
};
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const bounded = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max;
export const validPlaceId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9_-]{1,256}$/.test(value);
const modes: readonly string[] = ['DRIVE', 'WALK', 'BICYCLE', 'TRANSIT'];

/** Validate server frames at the network boundary; never accept arbitrary link URLs. */
export function readLocationState(value: unknown): LocationState | undefined {
  if (!record(value) || !['connecting', 'resolving', 'routing', 'complete', 'clarification', 'error'].includes(String(value.status))) return undefined;
  if (value.message !== undefined && !bounded(value.message, 600)) return undefined;
  if (value.places !== undefined && (!Array.isArray(value.places) || value.places.length > 6)) return undefined;
  const places: MapPlace[] = [];
  for (const item of (value.places ?? []) as unknown[]) {
    if (!record(item) || !validPlaceId(item.id) || !bounded(item.name, 200) || !bounded(item.address, 500) || !['origin', 'destination', 'candidate'].includes(String(item.role))) return undefined;
    places.push({ id: item.id, name: item.name, address: item.address, role: item.role as MapPlace['role'] });
  }
  let route: MapRoute | undefined;
  if (value.route !== undefined) {
    const r = value.route;
    if (!record(r) || typeof r.distanceMeters !== 'number' || !Number.isFinite(r.distanceMeters) || r.distanceMeters < 0 || r.distanceMeters > 100_000_000 || typeof r.durationSeconds !== 'number' || !Number.isFinite(r.durationSeconds) || r.durationSeconds < 0 || r.durationSeconds > 10_000_000 || !modes.includes(String(r.mode)) || typeof r.trafficAware !== 'boolean' || value.status !== 'complete' || !places.some(p => p.role === 'origin') || !places.some(p => p.role === 'destination')) return undefined;
    route = { distanceMeters: r.distanceMeters, durationSeconds: r.durationSeconds, mode: r.mode as TravelMode, trafficAware: r.trafficAware };
  }
  return { status: value.status as LocationState['status'], ...(value.message ? { message: value.message as string } : {}), ...(bounded(value.code, 48) ? { code: value.code } : {}), ...(places.length ? { places } : {}), ...(route ? { route } : {}), ...(typeof value.checkedAt === 'string' && Number.isFinite(Date.parse(value.checkedAt)) ? { checkedAt: value.checkedAt } : {}) };
}

export const mapsPlaceUrl = (place: MapPlace): string => `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: place.name, query_place_id: place.id })}`;
export function mapsDirectionsUrl(places: readonly MapPlace[], mode: TravelMode): string | undefined {
  const origin = places.find(p => p.role === 'origin');
  const destination = places.find(p => p.role === 'destination');
  if (!origin || !destination) return undefined;
  const travelmode = { DRIVE: 'driving', WALK: 'walking', BICYCLE: 'bicycling', TRANSIT: 'transit' }[mode];
  return `https://www.google.com/maps/dir/?${new URLSearchParams({ api: '1', origin: origin.name, origin_place_id: origin.id, destination: destination.name, destination_place_id: destination.id, travelmode })}`;
}
export function mapEmbedUrl(state: LocationState, key: string | undefined): string | undefined {
  if (!key || state.status !== 'complete') return undefined;
  const origin = state.places?.find(p => p.role === 'origin');
  const destination = state.places?.find(p => p.role === 'destination');
  if (origin && destination && state.route) {
    const mode = { DRIVE: 'driving', WALK: 'walking', BICYCLE: 'bicycling', TRANSIT: 'transit' }[state.route.mode];
    return `https://www.google.com/maps/embed/v1/directions?${new URLSearchParams({ key, origin: `place_id:${origin.id}`, destination: `place_id:${destination.id}`, mode })}`;
  }
  const place = state.places?.[0];
  return place ? `https://www.google.com/maps/embed/v1/place?${new URLSearchParams({ key, q: `place_id:${place.id}` })}` : undefined;
}
