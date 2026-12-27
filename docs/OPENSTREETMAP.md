# OpenStreetMap location lookups

Kavora's explicit place and route questions use a server-side OpenStreetMap data stack. The browser receives ordinary assistant text only: no map cards, progress events, coordinates, or raw provider payloads.

## Providers

- Geocoding: Photon (https://photon.komoot.io/api/) using OpenStreetMap place data.
- Routing: FOSSGIS OSRM endpoints at https://routing.openstreetmap.de for car, bicycle, and foot profiles.
- Attribution: successful answers identify OpenStreetMap contributors (ODbL) and OSRM/FOSSGIS.

The default public endpoints are community/demo infrastructure for occasional, low-volume use. They have no production uptime or capacity guarantee. Photon may throttle extensive use; FOSSGIS asks clients to stay at or below one request per second and avoid heavy use. Kavora serializes requests per provider within each running process and applies per-client and deployment-wide limits. These controls do not create a cross-instance service-level guarantee. For sustained production traffic, configure compatible self-hosted OSM services or select a provider whose terms and capacity cover the deployment.

## Configuration

No Google key, billing account, or browser map key is required. Optional server-only endpoint overrides:

    KAVORA_OSM_GEOCODER_URL=https://your-photon-host.example/api/
    KAVORA_OSM_ROUTER_URL=https://your-osrm-host.example

Both endpoints must use HTTPS. The geocoder must expose the Photon GeoJSON API; the router must expose OSRM route endpoints at /routed-car, /routed-bike, and /routed-foot. Never put private endpoints or credentials in NEXT_PUBLIC variables.

## Accuracy and privacy

- Only explicit place and route intents trigger external requests.
- Provider-returned OSM object IDs are used; ambiguous matches require clarification.
- Distance and duration come only from a valid OSRM response. No straight-line estimate, AI-generated metric, or live-traffic claim is used.
- Public-transport routing is not supported by this adapter.
- Responses are bounded, requests have a deadline, redirects are rejected, and caller cancellation aborts upstream work.
- Private chat and KAVORA_SERVER_PROVIDERS=off never call an external map provider.
- Coordinates and structured provider payloads are not sent to the browser or stored as structured transcript fields. Only the normal natural-language answer is part of the chat transcript.
- Search text and provider responses are not logged. Users should not submit confidential addresses to public community endpoints.

Review current service terms before deployment:
- Photon: https://github.com/komoot/photon#demo-server
- FOSSGIS routing: https://routing.openstreetmap.de/about.html
- OSM attribution: https://www.openstreetmap.org/copyright
