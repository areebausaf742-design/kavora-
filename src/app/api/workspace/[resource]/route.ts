import { z } from 'zod';
import { validateWebhookUrl } from '@/features/pillars/integrations';
import { withRequestOwner } from '@/server/db/request-owner';
import {
  isSupabaseConfigured,
  supabaseDelete,
  supabaseSelect,
  supabaseSelectResult,
  supabaseUpsert,
} from '@/server/supabase/client';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type ResourceConfig = {
  table: string;
  max: number;
  hasId: boolean;
  hasUpdatedAt: boolean;
  /** Timestamp column that exists on the table and is used for newest-first lists. */
  orderBy: string;
};

const resourceConfig = {
  spaces: {
    table: 'kavora_conversation_spaces',
    max: 100,
    hasId: true,
    hasUpdatedAt: true,
    orderBy: 'created_at',
  },
  branches: {
    table: 'kavora_thread_branches',
    max: 500,
    hasId: true,
    hasUpdatedAt: false,
    orderBy: 'created_at',
  },
  provenance: {
    table: 'kavora_message_provenance',
    max: 1_000,
    hasId: false,
    hasUpdatedAt: false,
    orderBy: 'retrieved_at',
  },
  assets: {
    table: 'kavora_multimodal_assets',
    max: 500,
    hasId: true,
    hasUpdatedAt: false,
    orderBy: 'created_at',
  },
  research: {
    table: 'kavora_research_reports',
    max: 200,
    hasId: true,
    hasUpdatedAt: true,
    orderBy: 'created_at',
  },
  routing: {
    table: 'kavora_model_routing_events',
    max: 1_000,
    hasId: true,
    hasUpdatedAt: false,
    orderBy: 'created_at',
  },
  personalization: {
    table: 'kavora_user_memory_preferences',
    max: 1,
    hasId: false,
    hasUpdatedAt: true,
    orderBy: 'updated_at',
  },
  integrations: {
    table: 'kavora_integration_connections',
    max: 50,
    hasId: true,
    hasUpdatedAt: true,
    orderBy: 'updated_at',
  },
} as const satisfies Record<string, ResourceConfig>;

type Resource = keyof typeof resourceConfig;

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

const resourceSchema = z.enum(Object.keys(resourceConfig) as [Resource, ...Resource[]]);
const idSchema = z.string().uuid();
const bodySchema = z
  .object({
    id: z.string().uuid().optional(),
    data: z.record(z.string(), z.unknown()),
  })
  .strict();

const allowedFields = {
  spaces: new Set(['name', 'description', 'pinned_thread_ids', 'sort_order']),
  branches: new Set(['parent_thread_id', 'branched_from_message_id', 'child_thread_id', 'branch_title']),
  provenance: new Set([
    'message_id',
    'source_index',
    'title',
    'url',
    'domain',
    'snippet',
    'quote',
    'credibility_label',
  ]),
  assets: new Set([
    'thread_id',
    'message_id',
    'file_name',
    'mime_type',
    'size_bytes',
    'extracted_text',
    'extraction_status',
  ]),
  research: new Set([
    'thread_id',
    'message_id',
    'topic',
    'status',
    'summary',
    'sources',
    'verified_claims',
    'follow_up_questions',
  ]),
  routing: new Set([
    'thread_id',
    'message_id',
    'requested_tier',
    'selected_tier',
    'task_signals',
    'fallback_reason',
    'latency_ms',
  ]),
  personalization: new Set([
    'custom_instructions',
    'response_style',
    'default_web_search',
    'default_deep_research',
    'default_extended_thinking',
    'memory_enabled',
  ]),
  integrations: new Set(['provider', 'status', 'scopes', 'metadata', 'last_error', 'connected_at']),
} satisfies Record<Resource, Set<string>>;

function resolveResource(value: string) {
  const parsed = resourceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function unavailable() {
  return Response.json(
    { error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Workspace persistence is unavailable.' } },
    { status: 503, headers: NO_STORE },
  );
}

function notFound() {
  return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404, headers: NO_STORE });
}

function sanitizeData(resource: Resource, input: Record<string, unknown>) {
  const allowed = allowedFields[resource];
  const row: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (allowed.has(key)) row[key] = value;
  }
  return row;
}

export async function GET(request: Request, context: { params: Promise<{ resource: string }> }) {
  const resource = resolveResource((await context.params).resource);
  if (!resource) return notFound();

  return withRequestOwner(request, async (ownerId) => {
    if (!isSupabaseConfigured()) return unavailable();
    const { table, max, orderBy } = resourceConfig[resource];
    const rows = await supabaseSelect<Record<string, unknown>>(
      table,
      `owner_id=eq.${encodeURIComponent(ownerId)}&order=${orderBy}.desc&limit=${max}`,
    );
    return Response.json({ resource, items: rows }, { headers: NO_STORE });
  });
}

export async function POST(request: Request, context: { params: Promise<{ resource: string }> }) {
  const resource = resolveResource((await context.params).resource);
  if (!resource) return notFound();

  return withRequestOwner(request, async (ownerId) => {
    if (!isSupabaseConfigured()) return unavailable();

    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: { code: 'VALIDATION_ERROR', issues: parsed.error.issues } },
        { status: 400, headers: NO_STORE },
      );
    }

    const data = sanitizeData(resource, parsed.data.data);
    if (resource === 'integrations') {
      const endpoint = data.metadata;
      if (
        endpoint &&
        typeof endpoint === 'object' &&
        !Array.isArray(endpoint) &&
        typeof (endpoint as { webhook_url?: unknown }).webhook_url === 'string'
      ) {
        try {
          validateWebhookUrl((endpoint as { webhook_url: string }).webhook_url);
        } catch (error) {
          return Response.json(
            {
              error: {
                code: 'VALIDATION_ERROR',
                message: error instanceof Error ? error.message : 'Invalid integration endpoint.',
              },
            },
            { status: 400, headers: NO_STORE },
          );
        }
      }
    }

    const config = resourceConfig[resource];
    const row: Record<string, unknown> = { ...data, owner_id: ownerId };

    if (config.hasId && parsed.data.id) {
      // The upsert merges on the primary key, so a caller-supplied id must never
      // be allowed to overwrite a row that belongs to a different workspace.
      const existing = await supabaseSelectResult<{ owner_id: string }>(
        config.table,
        `id=eq.${encodeURIComponent(parsed.data.id)}&select=owner_id&limit=1`,
      );
      if (!existing.ok) return unavailable();
      if (existing.data.some((item) => item.owner_id !== ownerId)) return notFound();
      row.id = parsed.data.id;
    }
    if (config.hasUpdatedAt) row.updated_at = new Date().toISOString();

    const ok = await supabaseUpsert(config.table, [row]);
    if (!ok) return unavailable();
    return Response.json({ ok: true, item: row }, { status: 201, headers: NO_STORE });
  });
}

export async function DELETE(request: Request, context: { params: Promise<{ resource: string }> }) {
  const resource = resolveResource((await context.params).resource);
  if (!resource) return notFound();

  return withRequestOwner(request, async (ownerId) => {
    if (!isSupabaseConfigured()) return unavailable();
    if (!resourceConfig[resource].hasId) {
      return Response.json(
        { error: { code: 'UNSUPPORTED_OPERATION', message: 'This workspace resource cannot be deleted by id.' } },
        { status: 405, headers: NO_STORE },
      );
    }

    const parsedId = idSchema.safeParse(new URL(request.url).searchParams.get('id'));
    if (!parsedId.success) {
      return Response.json({ error: { code: 'VALIDATION_ERROR' } }, { status: 400, headers: NO_STORE });
    }

    const ok = await supabaseDelete(resourceConfig[resource].table, parsedId.data, ownerId);
    if (!ok) return unavailable();
    return new Response(null, { status: 204, headers: NO_STORE });
  });
}
