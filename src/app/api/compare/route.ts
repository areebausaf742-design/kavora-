import { compareModels, comparisonProviderConfig, validateComparisonInput } from '@/features/compare/compare-engine';

export async function POST(request: Request): Promise<Response> {
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json({ error: 'Request body must contain valid JSON.' }, { status: 400 });
  }

  const input = validateComparisonInput(payload);
  if (!input) {
    return Response.json(
      {
        error: 'Invalid comparison request.',
        details: 'Provide a non-empty prompt and two or three distinct supported model IDs.',
      },
      { status: 400 },
    );
  }

  let config;
  try { config = comparisonProviderConfig(payload, request.headers); }
  catch { return Response.json({ error: 'Invalid provider configuration.' }, { status: 400 }); }
  try {
    const comparison = await compareModels(input.prompt, input.models, request.signal, config);
    return Response.json(comparison, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch {
    return Response.json({ error: 'Comparison could not be completed. Please try again.' }, { status: 500 });
  }
}
