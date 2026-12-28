import { createRateLimiter, rateLimitResponse } from '@/lib/ai/rate-limit';
import type { LocationIntent } from '@/lib/location-intent';
import { lookupOpenStreetMap, osmError } from './openstreetmap';
import type { LocationState, MapPlace } from '@/types/location';

const locationLimiter = createRateLimiter({ prefix: 'osm-location', limit: 6, windowMs: 60_000 });
const globalLocationLimiter = createRateLimiter({ prefix: 'osm-location-global', limit: 30, windowMs: 60_000 });

function distance(meters: number): string {
  return meters < 1000 ? Math.round(meters) + ' m' : (meters / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 }) + ' km';
}
function duration(seconds: number): string {
  const mins = Math.max(1, Math.ceil(seconds / 60));
  return mins >= 60 ? Math.floor(mins / 60) + ' hr' + (mins % 60 ? ' ' + (mins % 60) + ' min' : '') : mins + ' min';
}
function placeText(place: MapPlace): string {
  return place.address && place.address !== place.name ? place.name + ', ' + place.address : place.name;
}
function attribution(state: LocationState): string {
  const osm = 'Map data © OpenStreetMap contributors (ODbL).';
  return state.geocoderProvider === 'geoapify'
    ? ' Powered by [Geoapify](https://www.geoapify.com/); ' + osm
    : ' ' + osm;
}
function answer(state: LocationState): string {
  if (state.message) return state.message + (state.places?.length ? attribution(state) : '');
  const places = state.places ?? [];
  const origin = places.find(p => p.role === 'origin');
  const destination = places.find(p => p.role === 'destination');
  if (state.route && origin && destination) {
    const mode = { DRIVE: 'by car', WALK: 'on foot', BICYCLE: 'by bicycle', TRANSIT: 'by public transport' }[state.route.mode];
    return 'The OpenStreetMap-based route from ' + placeText(origin) + ' to ' + placeText(destination) + ' is about ' + distance(state.route.distanceMeters) + ' ' + mode + ', with an estimated travel time of ' + duration(state.route.durationSeconds) + '. This is a route estimate, not live traffic.' + attribution(state) + ' Routing by OSRM/FOSSGIS.';
  }
  if (places[0]) return 'I found ' + placeText(places[0]) + '.' + attribution(state);
  return 'I could not verify a matching place. Please include its city or full address.';
}

/** Location lookups use the ordinary answer stream; no map/progress UI events are sent. */
export async function createLocationResponse(intent: LocationIntent, options: {
  request: Request; headers: Headers; clientKey: string; privateChat: boolean; allowProviders: boolean;
}): Promise<Response> {
  let immediate: LocationState | undefined;
  if (options.privateChat) immediate = { status: 'error', code: 'private_chat', message: 'Location lookups are unavailable in Private chat. I will not send private-chat content to an external map provider.' };
  else if (intent.kind === 'clarification') immediate = { status: 'clarification', message: intent.message };
  else if (!options.allowProviders) immediate = { status: 'error', code: 'providers_disabled', message: 'External location lookups are disabled for this chat.' };

  if (!immediate) {
    const limit = await locationLimiter.checkAsync(options.clientKey);
    if (!limit.allowed) return rateLimitResponse(limit, 'Too many location lookups. Please wait a moment.');
    const globalLimit = await globalLocationLimiter.checkAsync('all');
    if (!globalLimit.allowed) return rateLimitResponse(globalLimit, 'Location lookup capacity is temporarily reached. Please try again shortly.');
  }

  const abort = new AbortController();
  const signal = AbortSignal.any([options.request.signal, abort.signal]);
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const emit = (event: { type: 'delta'; content: string } | { type: 'done' }) => {
        // SSE events must end with real CR/LF delimiters; escaped backslash text is not a frame boundary.
        if (!closed && !signal.aborted) controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n'));
      };
      try {
        const state = immediate ?? await lookupOpenStreetMap(intent, { signal });
        if (signal.aborted || closed) return;
        emit({ type: 'delta', content: answer(state) });
        emit({ type: 'done' });
      } catch {
        if (!signal.aborted) {
          const state = osmError('provider_error');
          emit({ type: 'delta', content: answer(state) });
          emit({ type: 'done' });
        }
      } finally {
        if (!closed) { closed = true; controller.close(); }
      }
    },
    cancel() { closed = true; abort.abort(); },
  });
  return new Response(stream, { headers: options.headers });
}
