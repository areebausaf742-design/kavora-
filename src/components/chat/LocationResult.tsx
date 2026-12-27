'use client';
import '@/styles/location.css';
import { MapPin, Navigation, ArrowUpRight } from 'lucide-react';
import { mapEmbedUrl, mapsDirectionsUrl, mapsPlaceUrl, type LocationState } from '@/types/location';

export function LocationStatus({ state }: { state: LocationState }) {
  const routing = state.status === 'routing';
  return (
    <div className="kv-location-status" role="status" aria-live="polite" data-streaming-indicator="true">
      <span className="kv-location-beacon" aria-hidden="true"><span /><MapPin /></span>
      <span className="kv-location-status-copy">
        <span className="kv-location-status-title">{routing ? 'Checking your route…' : 'Connecting to Google Maps…'}</span>
        <span className="kv-location-status-detail">{routing ? 'Calculating the route and estimated travel time' : 'Finding the right place, not guessing'}</span>
      </span>
      <span className="kv-location-dots" aria-hidden="true"><i /><i /><i /></span>
    </div>
  );
}

const modeLabels = { DRIVE: 'Driving', WALK: 'Walking', BICYCLE: 'Cycling', TRANSIT: 'Public transport' };

export function LocationResult({ state }: { state: LocationState }) {
  const places = state.places ?? [];
  if (places.length === 0) return null;
  const embed = mapEmbedUrl(state, process.env.NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY);
  const directions = state.route ? mapsDirectionsUrl(places, state.route.mode) : undefined;
  const distance = state.route ? (state.route.distanceMeters < 1000 ? `${Math.round(state.route.distanceMeters)} m` : `${(state.route.distanceMeters / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })} km`) : '';
  const duration = state.route ? Math.max(1, Math.ceil(state.route.durationSeconds / 60)) : 0;
  const time = duration >= 60 ? `${Math.floor(duration / 60)} hr${duration % 60 ? ` ${duration % 60} min` : ''}` : `${duration} min`;
  return (
    <section className="kv-location-result" aria-label={state.status === 'clarification' ? 'Matching places on Google Maps' : 'Google Maps result'}>
      {embed && <iframe className="kv-location-map" title={state.route ? 'Route on Google Maps' : 'Place on Google Maps'} src={embed} loading="lazy" referrerPolicy="strict-origin-when-cross-origin" allowFullScreen sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox" />}
      {state.route && (
        <div className="kv-location-route">
          <span className="kv-location-mode"><Navigation aria-hidden="true" />{modeLabels[state.route.mode]}</span>
          <div className="kv-location-metrics"><strong>{distance}</strong><span aria-hidden="true">·</span><span>About {time}</span></div>
          <p>{state.route.trafficAware ? 'Traffic-aware estimate' : 'Estimated travel time'} · Google Maps{state.checkedAt ? ` · checked ${new Date(state.checkedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}` : ''}</p>
          {state.route.mode === 'WALK' || state.route.mode === 'BICYCLE' ? <p>Use caution: walking and cycling directions may not reflect all sidewalks or paths.</p> : null}
        </div>
      )}
      <ol className="kv-location-places">
        {places.map((place, index) => (
          <li key={`${place.role}-${place.id}`}>
            <span className="kv-location-place-marker" aria-hidden="true">{state.route ? (place.role === 'origin' ? 'A' : 'B') : <MapPin />}</span>
            <a href={mapsPlaceUrl(place)} target="_blank" rel="noopener noreferrer"><span className="kv-location-place-name">{place.name}</span><span className="kv-location-place-address">{place.address}</span><span className="sr-only"> · Open in Google Maps, new tab</span></a>
            <ArrowUpRight className="kv-location-external" aria-hidden="true" />
            {index < places.length - 1 && state.route ? <span className="kv-location-place-trail" aria-hidden="true" /> : null}
          </li>
        ))}
      </ol>
      <div className="kv-location-footer"><span>Google Maps</span>{directions && <a href={directions} target="_blank" rel="noopener noreferrer">Open directions <ArrowUpRight aria-hidden="true" /><span className="sr-only"> in a new tab</span></a>}</div>
    </section>
  );
}
