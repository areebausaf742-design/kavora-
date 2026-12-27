import { createRateLimiter, rateLimitResponse } from '@/lib/ai/rate-limit';
import type { ChatStreamEvent } from '@/lib/ai/types';
import type { LocationIntent } from '@/lib/location-intent';
import { lookupGoogleMaps, mapsError } from './google-maps';
import type { LocationState } from '@/types/location';

const mapsLimiter = createRateLimiter({ prefix: 'maps', limit: 6, windowMs: 60_000 });
const globalMapsLimiter = createRateLimiter({ prefix: 'maps-global', limit: 120, windowMs: 60_000 });

export async function createLocationResponse(intent: LocationIntent, options: { request: Request; headers: Headers; clientKey: string; privateChat: boolean; allowProviders: boolean }): Promise<Response> {
  let immediate: LocationState | undefined;
  if (options.privateChat) immediate = { status: 'error', code: 'private_chat', message: 'Google Maps is unavailable in Private chat. Switch to a regular chat to look up places and routes. I won’t guess a location or distance.' };
  else if (intent.kind === 'clarification') immediate = { status: 'clarification', message: intent.message };
  else if (!options.allowProviders || !process.env.GOOGLE_MAPS_API_KEY?.trim()) immediate = mapsError('not_configured');
  if (!immediate) {
    const limit = await mapsLimiter.checkAsync(options.clientKey);
    if (!limit.allowed) return rateLimitResponse(limit, 'Too many Google Maps lookups. Please wait a moment.');
    const globalLimit = await globalMapsLimiter.checkAsync('all');
    if (!globalLimit.allowed) return rateLimitResponse(globalLimit, 'Google Maps lookup capacity is temporarily reached. Please try again shortly.');
  }
  const abort = new AbortController();
  const signal = AbortSignal.any([options.request.signal, abort.signal]);
  let closed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      const emit = (event: ChatStreamEvent) => { if (!closed && !signal.aborted) controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)); };
      try {
        // Flush the real start before awaiting any external request. No fake timer stages.
        if (!immediate) emit({ type: 'location', state: { status: 'connecting' } });
        const state = immediate ?? await lookupGoogleMaps(intent, { signal, onProgress: status => emit({ type: 'location', state: { status } }) });
        if (signal.aborted || closed) return;
        emit({ type: 'location', state });
        // Keep the persisted transcript free of Places payloads/addresses/route metrics;
        // fresh cards are deliberately session-only, not a stale Maps content cache.
        const text = state.message ?? (state.route ? 'I found a route on Google Maps. The verified distance and estimated travel time are shown below.' : 'I found this place on Google Maps. Its verified name and address are shown below.');
        emit({ type: 'delta', content: text });
        emit({ type: 'done' });
      } catch {
        if (!signal.aborted) {
          const state = mapsError('provider_error');
          emit({ type: 'location', state });
          emit({ type: 'delta', content: state.message! });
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
