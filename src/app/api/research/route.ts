import { synthesizeResearch, validateResearchRequest } from '@/features/research/research-engine';

export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: 'Request body must contain valid JSON.' }, { status: 400 });
  }

  const validation = validateResearchRequest(payload);
  if (!validation.success) {
    return Response.json(
      {
        error: 'Invalid research request.',
        details: validation.errors,
      },
      { status: 400 },
    );
  }

  try {
    const result = synthesizeResearch(validation.data);
    return Response.json(result, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return Response.json(
      { error: 'Research synthesis could not be completed. Please try again.' },
      { status: 500 },
    );
  }
}
