/** Shared deadlines for the user-visible AI request path. */
export const AI_TIMEOUTS = {
  provider: { builtInRequest: 15_000, modelDiscovery: 10_000, streamStep: 60_000, streamAttempt: 240_000, failoverDeadline: 285_000, capacityRetryBudget: 60_000, connectionVerify: 5_000, modelHealth: 8_000 },
  chat: { pdfFirstChunk: 180_000, pdfRead: 240_000, routeBudget: 270_000, laneHedge: 2_500, clientFirstByte: 50_000, clientStreamIdle: 30_000, clientToolActiveIdle: 60_000, clientExtendedThinkingIdle: 90_000, clientDeepResearchIdle: 90_000 },
  tools: { liveIntelligence: 3_000, upstashRequest: 2_500, mcpRequest: 20_000, webSearch: 8_000, pageFetch: 6_000 },
} as const;

/** Emit a safe timeout event without prompts, user content, or credentials. */
export function logTimeoutFired(name: string, timeoutMs: number): void {
  console.warn('[kavora.timeout]', { name, timeoutMs });
}

/** Named AbortSignal timeout so logs identify which layer's deadline fired. */
export function createTimeoutSignal(name: string, timeoutMs: number): AbortSignal {
  const signal = AbortSignal.timeout(timeoutMs);
  signal.addEventListener('abort', () => logTimeoutFired(name, timeoutMs), { once: true });
  return signal;
}
