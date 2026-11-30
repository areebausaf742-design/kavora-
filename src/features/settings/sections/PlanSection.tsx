'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { Brain, Layers, MessagesSquare } from 'lucide-react';
import { SettingsCard } from '../SettingsCard';
import { SettingsHeader } from '../SettingsHeader';
import { SettingsRow } from '../SettingsRow';
import { useSettings } from '../use-settings';
import { parseWorkspace, STORAGE_KEY } from '@/lib/workspace-storage';
import { estimateMessagesTokens } from '@/lib/token-estimator';
import { extractThreadArtifacts } from '@/features/artifacts/artifact-store';
import { MEMORY_STORAGE_KEY, parseMemories } from '@/features/memory/memory-store';
import type { Message } from '@/types/workspace';

interface UsageMetrics {
  chats: number;
  messages: number;
  tokens: number;
  artifacts: number;
  memoryItems: number;
}

type UsageMode = 'guest' | 'syncing' | 'synced' | 'sync-error';

interface RemoteThreadSummary {
  id: string;
  messageCount?: number;
  artifactCount?: number;
}

interface RemoteArtifactSummary {
  id: string;
}

interface RemotePage<T> {
  items: T[];
  nextCursor?: string | null;
  total?: number;
}

interface RemoteThreadDetail {
  messages?: Message[];
}

interface SyncLinks {
  threads?: Record<string, { remoteId?: string }>;
  artifacts?: Record<string, { remoteId?: string }>;
}

const SYNC_LINKS_KEY = 'kavora.workspace.api-sync.v1';
const emptySubscribe = () => () => {};

const EMPTY_USAGE: UsageMetrics = {
  chats: 0,
  messages: 0,
  tokens: 0,
  artifacts: 0,
  memoryItems: 0,
};

function formatCount(value: number): string {
  return value.toLocaleString('en-US');
}

function readSyncLinks(): SyncLinks {
  try {
    const raw = window.localStorage.getItem(SYNC_LINKS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as SyncLinks | null;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function readLocalUsage(): {
  metrics: UsageMetrics;
  threadsById: Map<string, { messageCount: number; tokens: number }>;
  localArtifactIds: string[];
} {
  try {
    const rawWorkspace = window.localStorage.getItem(STORAGE_KEY);
    const snapshot = rawWorkspace ? parseWorkspace(rawWorkspace) : null;
    const threadsById = new Map<string, { messageCount: number; tokens: number }>();
    let localMessages: Message[] = [];

    if (snapshot) {
      for (const thread of snapshot.threads) {
        const msgs = snapshot.conversations[thread.id] ?? [];
        threadsById.set(thread.id, {
          messageCount: msgs.length,
          tokens: estimateMessagesTokens(msgs),
        });
      }
      localMessages = Object.values(snapshot.conversations).flat();
    }

    const threadArtifacts = extractThreadArtifacts();
    const localArtifactIds = threadArtifacts.map((item) => item.id);

    const rawMemory = window.localStorage.getItem(MEMORY_STORAGE_KEY);
    const parsedMemory = rawMemory ? parseMemories(rawMemory) : null;

    return {
      metrics: {
        chats: snapshot ? snapshot.threads.length : 0,
        messages: localMessages.length,
        tokens: estimateMessagesTokens(localMessages),
        artifacts: threadArtifacts.length,
        memoryItems: parsedMemory ? parsedMemory.length : 0,
      },
      threadsById,
      localArtifactIds,
    };
  } catch {
    return {
      metrics: EMPTY_USAGE,
      threadsById: new Map(),
      localArtifactIds: [],
    };
  }
}

async function fetchAllPages<T>(baseUrl: string): Promise<{ items: T[]; total: number }> {
  const items: T[] = [];
  let cursor: string | null = null;
  let total = 0;

  for (let page = 0; page < 20; page += 1) {
    const separator = baseUrl.includes('?') ? '&' : '?';
    const url = `${baseUrl}${separator}limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const response = await fetch(url, { credentials: 'include' });
    if (!response.ok) {
      throw new Error(`Failed to fetch ${baseUrl}: ${response.status}`);
    }
    const data = (await response.json()) as RemotePage<T>;
    if (Array.isArray(data.items)) {
      items.push(...data.items);
    }
    if (typeof data.total === 'number') {
      total = data.total;
    }
    cursor = typeof data.nextCursor === 'string' && data.nextCursor ? data.nextCursor : null;
    if (!cursor) break;
  }

  return { items, total: Math.max(total, items.length) };
}

export function PlanSection() {
  const { user } = useSettings();
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [usage, setUsage] = useState<UsageMetrics>(EMPTY_USAGE);
  const [mode, setMode] = useState<UsageMode>('guest');

  useEffect(() => {
    let cancelled = false;

    const loadUsage = async () => {
      await Promise.resolve();
      if (cancelled) return;

      const local = readLocalUsage();
      setUsage(local.metrics);

      if (!user) {
        setMode('guest');
        return;
      }

      setMode('syncing');

      try {
        const [threadsResult, artifactsResult] = await Promise.all([
          fetchAllPages<RemoteThreadSummary>('/api/threads'),
          fetchAllPages<RemoteArtifactSummary>('/api/artifacts'),
        ]);

        const links = readSyncLinks();
        const remoteThreadByLocalId = new Map<string, string>();
        for (const [localId, link] of Object.entries(links.threads ?? {})) {
          if (link?.remoteId) remoteThreadByLocalId.set(localId, link.remoteId);
        }

        const remoteArtifactIds = new Set(artifactsResult.items.map((item) => item.id));
        const remoteThreadIds = new Set(threadsResult.items.map((item) => item.id));

        const detailMap = new Map<string, number>();
        const threadsWithMessages = threadsResult.items
          .filter((thread) => (thread.messageCount ?? 0) > 0)
          .slice(0, 50);

        await Promise.all(
          threadsWithMessages.map(async (thread) => {
            try {
              const res = await fetch(`/api/threads/${encodeURIComponent(thread.id)}`, {
                credentials: 'include',
              });
              if (!res.ok) return;
              const detail = (await res.json()) as RemoteThreadDetail;
              if (Array.isArray(detail.messages)) {
                detailMap.set(thread.id, estimateMessagesTokens(detail.messages));
              }
            } catch {
              // Keep best-effort token estimate if a single thread detail fails.
            }
          }),
        );

        if (cancelled) return;

        // Reconcile server threads with any local-only (unsynced) threads.
        const localByRemoteId = new Map<
          string,
          { messageCount: number; tokens: number }
        >();
        let unsyncedChats = 0;
        let unsyncedMessages = 0;
        let unsyncedTokens = 0;

        for (const [localId, localStats] of local.threadsById.entries()) {
          const linkedRemoteId = remoteThreadByLocalId.get(localId);
          const matchedRemoteId =
            linkedRemoteId && remoteThreadIds.has(linkedRemoteId)
              ? linkedRemoteId
              : remoteThreadIds.has(localId)
                ? localId
                : null;

          if (matchedRemoteId) {
            const existing = localByRemoteId.get(matchedRemoteId);
            localByRemoteId.set(matchedRemoteId, {
              messageCount: Math.max(existing?.messageCount ?? 0, localStats.messageCount),
              tokens: Math.max(existing?.tokens ?? 0, localStats.tokens),
            });
          } else {
            unsyncedChats += 1;
            unsyncedMessages += localStats.messageCount;
            unsyncedTokens += localStats.tokens;
          }
        }

        let serverMessages = 0;
        let serverTokens = 0;
        for (const thread of threadsResult.items) {
          const matchedLocal = localByRemoteId.get(thread.id);
          serverMessages += Math.max(
            thread.messageCount ?? 0,
            matchedLocal?.messageCount ?? 0,
          );
          serverTokens += Math.max(
            detailMap.get(thread.id) ?? 0,
            matchedLocal?.tokens ?? 0,
          );
        }

        const linkedArtifactRemoteIds = new Set(
          Object.values(links.artifacts ?? {})
            .map((link) => link?.remoteId)
            .filter((id): id is string => Boolean(id)),
        );
        let unsyncedArtifacts = 0;
        for (const localArtifactId of local.localArtifactIds) {
          const rawId = localArtifactId.replace(/^thread-/, '');
          const linked = links.artifacts?.[localArtifactId]?.remoteId ?? links.artifacts?.[rawId]?.remoteId;
          const onServer =
            (linked && remoteArtifactIds.has(linked)) ||
            remoteArtifactIds.has(localArtifactId) ||
            remoteArtifactIds.has(rawId) ||
            linkedArtifactRemoteIds.has(rawId);
          if (!onServer) unsyncedArtifacts += 1;
        }

        setUsage({
          chats: Math.max(threadsResult.total, threadsResult.items.length) + unsyncedChats,
          messages: Math.max(serverMessages + unsyncedMessages, local.metrics.messages),
          tokens: Math.max(serverTokens + unsyncedTokens, local.metrics.tokens),
          artifacts:
            Math.max(artifactsResult.total, artifactsResult.items.length) +
            unsyncedArtifacts,
          memoryItems: local.metrics.memoryItems,
        });
        setMode('synced');
      } catch {
        if (!cancelled) {
          setUsage(local.metrics);
          setMode('sync-error');
        }
      }
    };

    void loadUsage();

    return () => {
      cancelled = true;
    };
  }, [user]);

  const usageLabel =
    mounted && user ? 'Synced Account Usage' : 'Guest Local Usage';

  const noteText = !mounted || !user
    ? 'Guest Local Usage — usage reflects chats, artifacts, and memory stored on this device.'
    : mode === 'syncing'
      ? 'Syncing account usage across your devices…'
      : mode === 'sync-error'
        ? 'Account sync is temporarily unavailable — showing usage stored on this device.'
        : 'Synced Account Usage — combines your cloud account and local device activity.';

  return (
    <div className="kv-settings-page">
      <SettingsHeader title="Plan and usage" backHref="/settings" />
      <div className="kv-settings-cards">
        <SettingsCard label={usageLabel}>
          <SettingsRow
            label="Usage scope"
            value={usageLabel}
          />
          <SettingsRow
            label="Chats"
            value={formatCount(usage.chats)}
            icon={MessagesSquare}
          />
          <SettingsRow label="Messages" value={formatCount(usage.messages)} />
          <SettingsRow
            label="Estimated tokens"
            value={formatCount(usage.tokens)}
          />
          <SettingsRow
            label="Artifacts"
            value={formatCount(usage.artifacts)}
            icon={Layers}
          />
          <SettingsRow
            label="Memory items"
            value={formatCount(usage.memoryItems)}
            icon={Brain}
          />
        </SettingsCard>
        <p className="kv-settings-note" role="status" aria-live="polite">
          {noteText}
        </p>
      </div>
    </div>
  );
}
