import { getOwner, withGuestCookie } from '@/server/settings/owner';
import {
  NO_STORE_HEADERS,
  getDatabaseForRequest,
  parseArtifactQuery,
  parseThreadQuery,
} from '@/server/db/repository';
import { listMemories, listShares, readSettings, readUsage } from '@/server/settings/store';
import { parseExtendedSettings } from '@/server/settings/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PAGE_LIMIT = 100;

function exportStamp(exportedAt: string): string {
  return exportedAt.replace(/[:.]/g, '-').replace('T', '-').slice(0, 19);
}

/**
 * GET /api/export — stream the owner's archive as JSON (attachment).
 * Streams page by page; never buffers the whole archive in memory.
 */
export async function GET(request: Request): Promise<Response> {
  let owner;
  try {
    owner = await getOwner(request);
  } catch {
    return Response.json(
      { error: { code: 'STORAGE_UNAVAILABLE', message: 'Export could not be started.' } },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  let database;
  try {
    database = await getDatabaseForRequest(owner.id);
  } catch {
    return withGuestCookie(
      Response.json(
        { error: { code: 'STORAGE_UNAVAILABLE', message: 'Export could not be started.' } },
        { status: 503, headers: NO_STORE_HEADERS },
      ),
      owner,
    );
  }

  const exportedAt = new Date().toISOString();
  const filename = `kavora-export-${exportStamp(exportedAt)}.json`;
  const headers = new Headers(NO_STORE_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Content-Disposition', `attachment; filename="${filename}"`);

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const enqueue = (chunk: string) => controller.enqueue(encoder.encode(chunk));
      try {
        // Settings + memories + usage + shares (small, owner-scoped).
        let settings: unknown = null;
        try {
          const stored = await readSettings(owner.id);
          settings = stored ? parseExtendedSettings(stored.data) : null;
        } catch {
          settings = null;
        }
        let memories: unknown[] = [];
        try {
          memories = (await listMemories(owner.id)).map((m) => ({
            id: m.id,
            text: m.text,
            source: m.source,
            createdAt: m.createdAt,
          }));
        } catch {
          memories = [];
        }
        const day = new Date().toISOString().slice(0, 10);
        let usage: unknown = { count: 0, limit: 40, day };
        try {
          usage = { count: await readUsage(owner.id, day), limit: 40, day };
        } catch {
          usage = { count: 0, limit: 40, day };
        }
        let shares: unknown[] = [];
        try {
          shares = (await listShares(owner.id)).map((s) => ({
            id: s.id,
            conversationId: s.conversationId,
            title: s.title,
            createdAt: s.createdAt,
            revokedAt: s.revokedAt,
          }));
        } catch {
          shares = [];
        }

        enqueue('{"version":1,"exportedAt":');
        enqueue(JSON.stringify(exportedAt));
        enqueue(',"settings":');
        enqueue(JSON.stringify(settings));
        enqueue(',"memories":');
        enqueue(JSON.stringify(memories));
        enqueue(',"usage":');
        enqueue(JSON.stringify(usage));
        enqueue(',"shares":');
        enqueue(JSON.stringify(shares));
        enqueue(',"conversations":[');

        let firstConversation = true;
        let threadCursor: string | null = null;
        for (;;) {
          const params = new URLSearchParams(`limit=${PAGE_LIMIT}`);
          if (threadCursor) params.set('cursor', threadCursor);
          const parsed = parseThreadQuery(params);
          if (!parsed.ok) break;
          const page = database.listThreads(owner.id, parsed.value);
          for (const summary of page.items) {
            const detail = database.getThreadDetail(owner.id, summary.id);
            const messages = [...detail.messages].sort(
              (a, b) => a.sequence - b.sequence || a.id.localeCompare(b.id),
            );
            if (!firstConversation) enqueue(',');
            firstConversation = false;
            enqueue(JSON.stringify({ thread: detail.thread, messages }));
          }
          threadCursor = page.nextCursor;
          if (!threadCursor) break;
        }

        enqueue('],"artifacts":[');
        let firstArtifact = true;
        let artifactCursor: string | null = null;
        for (;;) {
          const params = new URLSearchParams(`limit=${PAGE_LIMIT}`);
          if (artifactCursor) params.set('cursor', artifactCursor);
          const parsed = parseArtifactQuery(params);
          if (!parsed.ok) break;
          const page = database.listArtifacts(owner.id, parsed.value);
          for (const summary of page.items) {
            let record: unknown = summary;
            try {
              record = database.getArtifact(owner.id, summary.id);
            } catch {
              record = summary;
            }
            if (!firstArtifact) enqueue(',');
            firstArtifact = false;
            enqueue(JSON.stringify(record));
          }
          artifactCursor = page.nextCursor;
          if (!artifactCursor) break;
        }

        enqueue(']}');
        controller.close();
      } catch {
        controller.error(new Error('Export failed'));
      }
    },
  });

  return withGuestCookie(new Response(stream, { status: 200, headers }), owner);
}
