import { POST as executeWorkflow } from '@/app/api/workflows/execute/route';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Alias the existing executor so both endpoints share validation and guard state. */
export async function POST(request: Request): Promise<Response> {
  try {
    const response = await executeWorkflow(request);
    response.headers.set('Cache-Control', 'no-store');
    return response;
  } catch {
    return Response.json(
      { error: 'Workflow execution failed' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } },
    );
  }
}
