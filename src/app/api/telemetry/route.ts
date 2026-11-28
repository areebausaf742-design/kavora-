import { circuitBreaker, telemetry } from '@/server/orchestrator/dag-runner';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** Metadata only: no prompts, completions, credentials or raw upstream errors are retained. */
export async function GET(): Promise<Response> {
  return Response.json(
    { ...telemetry.snapshot(), circuits: circuitBreaker.health() },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
