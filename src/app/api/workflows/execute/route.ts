import {
  runWorkflow,
  validateWorkflow,
  WorkflowValidationError,
} from '@/server/orchestrator/dag-runner';
import { CircuitOpenError, TokenBudgetError } from '@/server/orchestrator/resilience';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export async function POST(request: Request): Promise<Response> {
  try {
    const reader = request.body?.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    if (reader) {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 128000) {
            await reader.cancel();
            return Response.json({ error: 'Request too large' }, { status: 413 });
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
    }
    const decoder = new TextDecoder();
    const text =
      chunks.map((chunk) => decoder.decode(chunk, { stream: true })).join('') + decoder.decode();
    let input: unknown;
    try {
      input = JSON.parse(text);
    } catch {
      throw new WorkflowValidationError('Invalid JSON');
    }
    const workflow = validateWorkflow(input);
    return Response.json(await runWorkflow(workflow, { signal: request.signal }), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    const status =
      error instanceof WorkflowValidationError
        ? 400
        : error instanceof TokenBudgetError
          ? 422
          : error instanceof CircuitOpenError
            ? 503
            : request.signal.aborted
              ? 499
              : 502;
    const message =
      error instanceof WorkflowValidationError ||
      error instanceof TokenBudgetError ||
      error instanceof CircuitOpenError
        ? error.message
        : 'Workflow execution failed';
    return Response.json({ error: message }, { status, headers: { 'Cache-Control': 'no-store' } });
  }
}
