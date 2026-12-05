import { z } from 'zod';
import { withRequestOwner } from '@/server/db/request-owner';
import {
  isSupabaseConfigured,
  supabaseDelete,
  supabaseSelect,
  supabaseUpsert,
} from '@/server/supabase/client';
import { validateWebhookUrl } from '@/features/pillars/integrations';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const resourceConfig = {
  spaces: { table: 'kavora_conversation_spaces', max: 100 },
  branches: { table: 'kavora_thread_branches', max: 500 },
  provenance: { table: 'kavora_message_provenance', max: 1_000 },
  assets: { table: 'kavora_multimodal_assets', max: 500 },
  research: { table: 'kavora_research_reports', max: 200 },
  routing: { table: 'kavora_model_routing_events', max: 1_000 },
  personalization: { table: 'kavora_personalization_profiles', max: 1 },
  integrations: { table: 'kavora_integration_connections', max: 50 },
} as const;

type Resource = keyof typeof resourceConfig;
const resourceSchema = z.enum(Object.keys(resourceConfig) as [Resource, ...Resource[]]);
const idSchema = z.string().uuid();
const bodySchema = z
  .object({ id: z.string().uuid().optional(), data: z.record(z.string(), z.unknown()) })
  .strict();

function resolveResource(value: string) {
  const parsed = resourceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function unavailable() {
  return Response.json(
    { error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Workspace persistence is unavailable.' } },
    { status: 503, headers: { 'Cache-Control': 'no-store' } },
  );
}

export async function GET(request: Request, context: { params: Promise<{ resource: string }> }) {
  const resource = resolveResource((await context.params).resource);
  if (!resource) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  return withRequestOwner(request, async (ownerId) => {
    if (!isSupabaseConfigured()) return unavailable();
    const { table, max } = resourceConfig[resource];
    const rows = await supabaseSelect<Record<string, unknown>>(
      table,
      `owner_id=eq.${encodeURIComponent(ownerId)}&order=created_at.desc&limit=${max}`,
    );
    return Response.json({ resource, items: rows }, { headers: { 'Cache-Control': 'no-store' } });
  });
}

export async function POST(request: Request, context: { params: Promise<{ resource: string }> }) {
  const resource = resolveResource((await context.params).resource);
  if (!resource) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  return withRequestOwner(request, async (ownerId) => {
    if (!isSupabaseConfigured()) return unavailable();
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json({ error: { code: 'VALIDATION_ERROR', issues: parsed.error.issues } }, { status: 400 });
    }
    if (resource === 'integrations') {
      const endpoint = parsed.data.data.webhook_url;
      if (typeof endpoint === 'string') validateWebhookUrl(endpoint);
    }
    const row = {
      ...parsed.data.data,
      id: parsed.data.id,
      owner_id: ownerId,
      updated_at: new Date().toISOString(),
    };
    const ok = await supabaseUpsert(resourceConfig[resource].table, [row]);
    if (!ok) return unavailable();
    return Response.json({ ok: true, item: row }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ resource: string }> }) {
  const resource = resolveResource((await context.params).resource);
  if (!resource) return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
  return withRequestOwner(request, async (ownerId) => {
    if (!isSupabaseConfigured()) return unavailable();
    const parsedId = idSchema.safeParse(new URL(request.url).searchParams.get('id'));
    if (!parsedId.success) return Response.json({ error: { code: 'VALIDATION_ERROR' } }, { status: 400 });
    const ok = await supabaseDelete(resourceConfig[resource].table, parsedId.data, ownerId);
    if (!ok) return unavailable();
    return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
  });
}
