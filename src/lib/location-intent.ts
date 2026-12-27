import type { ChatMessage } from '@/lib/ai/types';

export type TravelMode = 'DRIVE' | 'WALK' | 'BICYCLE' | 'TRANSIT';
export type LocationIntent =
  | { kind: 'place'; query: string }
  | { kind: 'route'; origin: string; destination: string; mode: TravelMode }
  | { kind: 'clarification'; message: string; origin?: string; destination?: string; mode?: TravelMode };

const missingOrigin = 'What is your starting place or full address? I won’t assume your current location.';
const clean = (value: string) => value.trim().replace(/[?.!]+$/, '').trim();
const currentLocation = /^(?:me|here|home|my (?:current )?location|current location|my home|my office|where I live)$/i;
function looksLikePlace(value: string): boolean {
  if (!/[\p{L}]/u.test(value) || /\b(?:summarize|explain|calculate|discharge|notes|password|passport|function|bug|vector|equation)\b|^(?:tell|write|what|why|how|my|your|our)\b/i.test(value)) return false;
  if (/\b(?:mall|airport|station|street|road|avenue|park|hospital|hotel|restaurant|cafe|café|museum|temple|mosque|church|city|village|university|stadium|Lucknow|Delhi|Mumbai)\b/i.test(value)) return true;
  const words = value.split(/[\s,]+/).filter(Boolean);
  return words.length > 0 && words.length <= 12 && words.every(word => /^[\p{Lu}\d][\p{L}\p{M}\d.'’()-]*$/u.test(word) || /^(?:of|the|and|de|del|la|&)$/.test(word));
}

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
  const priorUser = users.at(-2);
  const prior = priorUser ? detectLocationIntent([priorUser]) : null;
  const priorAssistant = messages.slice(0, -1).findLast(message => message.role === 'assistant')?.content ?? '';
  const askedForAddress = /^(?:What is (?:your|the) starting (?:place|address)|What is the destination’s full name)/.test(priorAssistant);
  if (askedForAddress && prior?.kind === 'clarification' && (prior.origin || prior.destination) && !/^(?:no|stop|thanks|thank you|never mind)\b/i.test(prompt)) {
    const address = clean(prompt);
    if (!currentLocation.test(address) && looksLikePlace(address)) return { kind: 'route', origin: prior.origin ?? address, destination: prior.destination ?? address, mode: prior.mode ?? 'DRIVE' };
  }
  prompt = prompt.replace(/^(?:please\s+|can you\s+|could you\s+)/i, '');
  // Travel modes belong to the command, never to a place such as Walk of Fame.
  const command = prompt.split(/\b(?:between|from)\b/i)[0]!;
  const mode: TravelMode = /\b(?:walk|walking|on foot)\b/i.test(command) ? 'WALK' : /\b(?:bicycle|bicycling|cycling)\b/i.test(command) ? 'BICYCLE' : /\b(?:transit|public transport)\b/i.test(command) ? 'TRANSIT' : 'DRIVE';
  const between = /^(?:(?:what(?:'s| is)|tell me|calculate|show me)\s+)?(?:the\s+)?(?:(?:driving|walking|cycling|road|travel)\s+)?(?:distance|route|directions|travel time)\s+between\s+(.+?)\s+and\s+(.+)$/i.exec(prompt);
  const from = /^(?:(?:what(?:'s| is)|tell me|show me|get)\s+)?(?:the\s+)?(?:(?:driving|walking|cycling|transit)\s+)?(?:distance|route|directions|travel time)\s+from\s+(.+?)\s+to\s+(.+)$/i.exec(prompt);
  const route = between ?? from;
  if (route) {
    const origin = clean(route[1]!);
    const destination = clean(route[2]!);
    if (currentLocation.test(origin)) return { kind: 'clarification', message: missingOrigin, destination, mode };
    if (currentLocation.test(destination)) return { kind: 'clarification', message: 'What is the destination’s full name and address?', origin, mode };
    if (!origin || !destination) return { kind: 'clarification', message: 'What are the full starting and destination addresses?' };
    if ((!looksLikePlace(origin) && !looksLikePlace(destination)) || !/[\p{L}]/u.test(origin) || !/[\p{L}]/u.test(destination) || /\b(?:summarize|discharge|notes|password|passport|function|bug|vector|equation)\b/i.test(`${origin} ${destination}`)) return null;
    return { kind: 'route', origin, destination, mode };
  }
  const to = /^(?:(?:show me|get)\s+)?(?:driving\s+|walking\s+)?(?:directions|route|distance)\s+to\s+(.+)$/i.exec(prompt);
  if (to) return { kind: 'clarification', message: missingOrigin, destination: clean(to[1]!), mode };
  const place = /^(?:where is|where’s|where's|location of|find the location of|show (?:me )?(?:a )?map of)\s+(.+)$/i.exec(prompt);
  const explicitMap = /^(?:find|show|locate)\s+(.+?)\s+on Google Maps[?.!]?$/i.exec(prompt);
  const query = clean(explicitMap?.[1] ?? place?.[1] ?? '');
  // Ordinary chat questions must not become an unsolicited external lookup.
  const nonGeographic = /\b(?:bug|function|error|file|module|method|class|config|setting|variable|button|menu|document|issue|ticket|project|password|passport|phone|wallet|keys|problem|memory|data|soul|mind)\b|^(?:my|your|our|his|her|their)\b/i.test(query);
  const namedPlace = looksLikePlace(query);
  if (query && !nonGeographic && (explicitMap || (place && (namedPlace || /^show /i.test(prompt))))) return { kind: 'place', query };
  return null;
}
