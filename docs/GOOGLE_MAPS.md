# Google Maps in Kavora chat

Location requests use a dedicated server-owned Places API (New) and Routes API path, not model-estimated locations or distances. No plugin UI is changed.

## Configure

1. In Google Cloud, enable billing, Places API (New), Routes API, and Maps Embed API. Review current Google pricing and set quota/billing alerts before enabling production traffic.
2. Set `GOOGLE_MAPS_API_KEY` in the server environment. Restrict it to Places API (New) and Routes API, and apply an appropriate server application restriction. Never expose this key in a public variable or client response.
3. For embedded maps, create a different key restricted to Maps Embed API and HTTP referrers for your approved Kavora domains. Set `NEXT_PUBLIC_GOOGLE_MAPS_EMBED_KEY` before building. This key is intentionally public; it must never be the server key. Without it, verified cards and Google Maps links still work.
4. Redeploy through the normal reviewed workflow. This change does not set secrets, modify production configuration, or enable paid APIs for you.

## Behavior and boundaries

- Examples: `Distance between Paarth Aadyant, Lucknow and Lulu Mall, Lucknow`; `Walking directions from A to B`; `Where is Lulu Mall Lucknow?` A follow-up `In Lucknow` carries the explicit city into the preceding route/place query.
- `Connecting to Google Maps…` is shown only once a configured lookup is admitted. Pin/ring/dot animation follows the real network operation; there are no artificial sleeps or timer-based fake progress stages. Reduced-motion users get a static status.
- Text Search results are resolved to canonical place IDs. Multiple matches ask for full addresses; no first-result assumption, inferred GPS or invented distance. Routes uses provider distance in meters and duration in seconds. Driving is traffic-aware; all travel times are estimates, not guarantees. Embedded directions may refresh to a different live route.
- Missing configuration, provider denial/outage, timeout and no route return an honest message, never model-generated fallback metrics. Private chat and `KAVORA_SERVER_PROVIDERS=off` do not call Google. No new API route is added.
- Only supported explicit location phrasing is intercepted. Coding prompts, attachments, repository reviews and Deep Research keep their existing routes. This is not a general natural-language location planner.
- A 12-second shared deadline bounds the entire Places + Routes operation. Stop/disconnect aborts it. Calls use fixed Google HTTPS hosts, no redirects, bounded response bodies and field masks. Keys travel in server headers, not URLs. Per-client (6/minute) and deployment-wide (120/minute) distributed-aware limits cap lookup volume; each route lookup makes at most three provider requests with no automatic retries.
- Google Maps attribution is visible. No photos, review text, hours or ratings are invented. No third-party map library or client-side REST credential is added. Browser framing is allowlisted only for `https://www.google.com/maps/embed/`; geolocation permission remains disabled.
- Google response cards are session-only and excluded from local/database snapshots. Reloaded turns explain that regeneration is needed for current Maps results. User-authored messages still follow ordinary chat retention. No location queries or provider responses are logged by the Maps adapter.

## Official references

- [Text Search (New)](https://developers.google.com/maps/documentation/places/web-service/text-search)
- [Compute routes](https://developers.google.com/maps/documentation/routes/compute_route_directions)
- [Maps Embed API](https://developers.google.com/maps/documentation/embed/embedding-map)
- [Places policies and attribution](https://developers.google.com/maps/documentation/places/web-service/policies)
- [API key security](https://developers.google.com/maps/api-security-best-practices)

Incomplete or ambiguous requests ask the user to repeat a full `Directions from … to …` or `Where is …?` request. Arbitrary bare follow-up messages are not interpreted as addresses or sent to Google.
