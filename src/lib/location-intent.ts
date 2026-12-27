import type { ChatMessage } from '@/lib/ai/types';

export type TravelMode = 'DRIVE' | 'WALK' | 'BICYCLE' | 'TRANSIT';
export type LocationIntent =
  | { kind: 'place'; query: string }
  | { kind: 'route'; origin: string; destination: string; mode: TravelMode }
  | { kind: 'clarification'; message: string };

const missingOrigin = 'What is your starting place or full address? I won’t assume your current location.';
const clean = (value: string) => value.trim().replace(/[?.!]+$/, '').trim();
const currentLocation = /^(?:me|here|my (?:current )?location|current location)$/i;

/** Conservative public intent only; no model output or inferred GPS is used. */
export function detectLocationIntent(messages: readonly Pick<ChatMessage, 'role' | 'content'>[]): LocationIntent | null {
  const users = messages.filter((message) => message.role === 'user');
  let prompt = users.at(-1)?.content.trim() ?? '';
  if (!prompt || prompt.length > 1200 || /```|\b(?:write|implement|code|algorithm|vectors?|coordinates? formula|API|build)\b/i.test(prompt)) return null;
  const city = /^(?:in|city is|the city is)\s+([\p{L}\p{M} .'-]{2,80})[.!]?$/iu.exec(prompt);
  if (city) {
    const previous = users.at(-2);
    const intent = previous ? detectLocationIntent([previous]) : null;
    if (intent?.kind === 'route') return { ...intent, origin: `${intent.origin}, ${clean(city[1]!)}`, destination: `${intent.destination}, ${clean(city[1]!)}` };
    if (intent?.kind === 'place') return { ...intent, query: `${intent.query}, ${clean(city[1]!)}` };
    return null;
  }
  prompt = prompt.replace(/^(?:please\s+|can you\s+|could you\s+)/i, '');
  const mode: TravelMode = /\b(?:walk|walking|on foot)\b/i.test(prompt) ? 'WALK' : /\b(?:bicycle|bicycling|cycling)\b/i.test(prompt) ? 'BICYCLE' : /\b(?:transit|public transport)\b/i.test(prompt) ? 'TRANSIT' : 'DRIVE';
  const between = /^(?:(?:what(?:'s| is)|tell me|calculate|show me)\s+)?(?:the\s+)?(?:(?:driving|walking|cycling|road|travel)\s+)?(?:distance|route|directions|travel time)\s+between\s+(.+?)\s+and\s+(.+)$/i.exec(prompt);
  const from = /^(?:(?:what(?:'s| is)|tell me|show me|get)\s+)?(?:the\s+)?(?:(?:driving|walking|cycling|transit)\s+)?(?:distance|route|directions|travel time)\s+from\s+(.+?)\s+to\s+(.+)$/i.exec(prompt);
  const route = between ?? from;
  if (route) {
    const origin = clean(route[1]!);
    const destination = clean(route[2]!);
    if (currentLocation.test(origin) || currentLocation.test(destination)) return { kind: 'clarification', message: missingOrigin };
    if (!origin || !destination) return { kind: 'clarification', message: 'What are the full starting and destination addresses?' };
    return { kind: 'route', origin, destination, mode };
  }
  if (/^(?:(?:show me|get)\s+)?(?:driving\s+|walking\s+)?(?:directions|route|distance)\s+to\s+/i.test(prompt)) return { kind: 'clarification', message: missingOrigin };
  const place = /^(?:where is|where’s|where's|location of|find the location of|show (?:me )?(?:a )?map of)\s+(.+)$/i.exec(prompt);
  if (place) return { kind: 'place', query: clean(place[1]!) };
  return null;
}
