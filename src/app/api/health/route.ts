import { MODEL_PROFILES } from '@/config/persona';
import { getEngineMode } from '@/lib/ai/engine';

export const dynamic = 'force-dynamic';

export function GET(): Response {
  return Response.json({
    status: 'ok',
    mode: getEngineMode(),
    models: Object.values(MODEL_PROFILES),
  });
}
