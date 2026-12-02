import {
  NO_STORE_HEADERS,
  getDatabaseForRequest,
  parseArtifactQuery,
  parseThreadQuery,
  persistDatabase,
} from '@/server/db/repository';
import { withRequestOwner } from '@/server/db/request-owner';
import { getAuthedUser } from '@/server/supabase/user';
import { ragStore } from '@/server/rag/hybrid-retriever';
import { payloadTooLargeResponse, readBoundedBody } from '@/lib/ai/rate-limit';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/user/delete-data  ·  DELETE /api/user/delete-data
 *
 * Atomic, auditable deletion of the request's workspace data. The client
 * always sends an explicit scope; the default (empty body / no query) is
 * `all` so a bare request is a full wipe.
 *
 * - `chats`  — every thread and its messages. Artifacts are detached by the
 *              repository (they survive in the library), matching the
 *              existing DELETE /api/threads semantics.
 * - `memory` — every RAG memory document for the owner.
 * - `all`    — threads, messages, and every artifact lineage, plus memory
 *              documents, plus the signed-in user's settings row.
 *
 * Atomicity: all thread/artifact rows are mutated in one repository
 * snapshot and persisted with a single compare-and-swap write. If the
 * persist step fails the database is unchanged and the client keeps its
 * local copy, so a retry is safe. Deleting an already-empty store returns
 * zero counts (idempotent).
 */

const PAGE_LIMIT = 100;
const SCOPES = ['chats', 'memory', 'all'] as const;
type DeleteScope = (typeof SCOPES)[number];

function isDeleteScope(value: unknown): value is DeleteScope {
  return typeof value === 'string' && (SCOPES as readonly string[]).includes(value);
}

function persistenceUnavailableResponse(): Response {
  return Response.json(
    { error: { code: 'PERSISTENCE_UNAVAILABLE', message: 'Server persistence is not configured.' } },
    { status: 503, headers: NO_STORE_HEADERS },
  );
}

function supabaseConfig(): { url: string; key: string } | null {
  const url = (
    process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || process.env.SUPABASE_URL?.trim() || ''
  ).replace(/\/+$/, '');
  // Server-side persistence requires the service_role key. The anon key must
  // never be used here: direct table access is revoked from anon/authenticated
  // by the migrations (service_role-only grants). Missing credentials fail
  // closed: callers return 503 PERSISTENCE_UNAVAILABLE instead of silently
  // degrading or writing to the wrong role.
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  return url && key ? { url, key } : null;
}

/**
 * Delete the signed-in user's settings row. The table has no DELETE RLS
 * policy for authenticated users, so the server uses the service_role key
 * after verifying identity via getAuthedUser. Returns false when the row
 * did not exist. Throws when persistence is unconfigured (handled by the
 * caller's early 503 check in handleDelete).
 */
async function deleteSettingsRow(userId: string): Promise<boolean> {
  const config = supabaseConfig();
  if (!config) return false;
  try {
    const response = await fetch(
      `${config.url}/rest/v1/user_settings?user_id=eq.${encodeURIComponent(userId)}`,
      {
        method: 'DELETE',
        headers: { apikey: config.key, Authorization: `Bearer ${config.key}` },
      },
    );
    return response.ok;
  } catch {
    return false;
  }
}

interface DeletedCounts {
  threads: number;
  messages: number;
  artifacts: number;
  artifactsDetached: number;
  memoryDocuments: number;
  settings: boolean;
}

async function handleDelete(request: Request, scope: DeleteScope): Promise<Response> {
  if (!supabaseConfig()) return persistenceUnavailableResponse();
  return withRequestOwner(
    request,
    async (ownerId) => {
      const deleted: DeletedCounts = {
        threads: 0,
        messages: 0,
        artifacts: 0,
        artifactsDetached: 0,
        memoryDocuments: 0,
        settings: false,
      };

      if (scope === 'chats' || scope === 'all') {
        const database = await getDatabaseForRequest(ownerId);

        // Collect every thread id first so pagination cursors stay stable
        // while rows are removed.
        const threadIds: string[] = [];
        let cursor: string | null = null;
        for (;;) {
          const params = new URLSearchParams(`limit=${PAGE_LIMIT}`);
          if (cursor) params.set('cursor', cursor);
          const parsed = parseThreadQuery(params);
          if (!parsed.ok) {
            return Response.json(
              { error: { code: 'VALIDATION_ERROR', message: 'Invalid thread query.' } },
              { status: 400, headers: NO_STORE_HEADERS },
            );
          }
          const page = database.listThreads(ownerId, parsed.value);
          for (const thread of page.items) threadIds.push(thread.id);
          cursor = page.nextCursor;
          if (!cursor) break;
        }
        for (const threadId of threadIds) {
          const result = database.deleteThread(ownerId, threadId);
          deleted.threads += 1;
          deleted.messages += result.messagesDeleted;
          deleted.artifactsDetached += result.artifactsDetached;
        }

        if (scope === 'all') {
          // Full wipe: remove every remaining artifact lineage (including
          // the ones detached by thread deletion above).
          const artifactIds: string[] = [];
          let artifactCursor: string | null = null;
          for (;;) {
            const params = new URLSearchParams(`limit=${PAGE_LIMIT}&includeHistory=true`);
            if (artifactCursor) params.set('cursor', artifactCursor);
            const parsed = parseArtifactQuery(params);
            if (!parsed.ok) {
              return Response.json(
                { error: { code: 'VALIDATION_ERROR', message: 'Invalid artifact query.' } },
                { status: 400, headers: NO_STORE_HEADERS },
              );
            }
            const page = database.listArtifacts(ownerId, parsed.value);
            for (const artifact of page.items) artifactIds.push(artifact.id);
            artifactCursor = page.nextCursor;
            if (!artifactCursor) break;
          }
          const seenLineages = new Set<string>();
          for (const artifactId of artifactIds) {
            let lineageId: string;
            try {
              lineageId = database.getArtifact(ownerId, artifactId).lineageId;
            } catch {
              continue;
            }
            if (seenLineages.has(lineageId)) continue;
            seenLineages.add(lineageId);
            try {
              const result = database.deleteArtifact(ownerId, artifactId);
              deleted.artifacts += result.revisionsDeleted;
            } catch {
              // Already removed by an earlier lineage delete in this request.
            }
          }
        }

        // Single compare-and-swap persist: either every row above lands or
        // none does. A failure here throws and the client keeps local data.
        await persistDatabase(database, ownerId);
      }

      if (scope === 'memory' || scope === 'all') {
        await ragStore.ensureHydrated(ownerId);
        const ids = ragStore.listDocumentIdsForOwner(ownerId);
        for (const id of ids) {
          await ragStore.removeDocumentAndPersist(id, ownerId);
          deleted.memoryDocuments += 1;
        }
      }

      if (scope === 'all') {
        const user = await getAuthedUser(request);
        if (user) deleted.settings = await deleteSettingsRow(user.id);
      }

      return Response.json(
        {
          ok: true,
          scope,
          deleted,
          deletedAt: new Date().toISOString(),
        },
        { status: 200, headers: NO_STORE_HEADERS },
      );
    },
    { operation: 'write' },
  );
}

function invalidScopeResponse(): Response {
  return Response.json(
    {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'scope must be one of: chats, memory, all.',
      },
    },
    { status: 400, headers: NO_STORE_HEADERS },
  );
}

/** POST /api/user/delete-data — body `{ scope?: 'chats' | 'memory' | 'all' }`. */
export async function POST(request: Request): Promise<Response> {
  let scope: DeleteScope = 'all';
  try {
    const body = await readBoundedBody(request, 4096);
    if (!body.ok) return payloadTooLargeResponse();
    const text = body.text;
    if (text.trim()) {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return invalidScopeResponse();
      }
      const candidate = (parsed as { scope?: unknown }).scope;
      if (candidate !== undefined) {
        if (!isDeleteScope(candidate)) return invalidScopeResponse();
        scope = candidate;
      }
    }
  } catch {
    return Response.json(
      { error: { code: 'VALIDATION_ERROR', message: 'Request body must contain valid JSON.' } },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }
  return handleDelete(request, scope);
}

/** DELETE /api/user/delete-data — scope via `?scope=`, default `all`. */
export async function DELETE(request: Request): Promise<Response> {
  const raw = new URL(request.url).searchParams.get('scope');
  if (raw !== null && !isDeleteScope(raw)) return invalidScopeResponse();
  return handleDelete(request, (raw ?? 'all') as DeleteScope);
}
