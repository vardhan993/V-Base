import { api } from "./api";
import { getStorage, setStorage } from "./storage";
import type { CapturedProspect } from "./types";
import type { MeResponse } from "./types";

export type QueueStatus =
  | "pending"
  | "syncing"
  | "synced"
  | "duplicate"
  | "needs_review"
  | "failed";

export interface QueueItem {
  localId: string;
  capturedAt: string;
  sourceUrl: string;
  userId: string;
  orgId: string;
  data: CapturedProspect;
  syncStatus: QueueStatus;
  retryCount: number;
  lastError: string;
  serverId: string;
}

const KEY = "vbase:offlineQueue";

export async function getOfflineQueue(): Promise<QueueItem[]> {
  const v = await getStorage<QueueItem[]>(KEY);
  return Array.isArray(v) ? v : [];
}

export async function setOfflineQueue(items: QueueItem[]): Promise<void> {
  await setStorage(KEY, items);
}

export function makeQueueItem(data: CapturedProspect, userId: string, orgId: string): QueueItem {
  return {
    localId: `offline-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    capturedAt: data.capturedAt || new Date().toISOString(),
    sourceUrl: data.sourceUrl,
    userId,
    orgId,
    data: { ...data },
    syncStatus: "pending",
    retryCount: 0,
    lastError: "",
    serverId: "",
  };
}

export async function enqueueCapture(data: CapturedProspect, userId: string, orgId: string): Promise<QueueItem> {
  const items = await getOfflineQueue();
  const item = makeQueueItem(data, userId, orgId);
  items.push(item);
  await setOfflineQueue(items);
  return item;
}

export async function removeQueueItem(localId: string): Promise<void> {
  const items = await getOfflineQueue();
  await setOfflineQueue(items.filter((i) => i.localId !== localId));
}

export async function updateQueueItem(localId: string, patch: Partial<QueueItem>): Promise<void> {
  const items = await getOfflineQueue();
  const idx = items.findIndex((i) => i.localId === localId);
  if (idx >= 0) {
    items[idx] = { ...items[idx], ...patch };
    await setOfflineQueue(items);
  }
}

export async function syncQueue(me: MeResponse | null): Promise<{ synced: number; duplicates: number; failed: number }> {
  const items = await getOfflineQueue();
  let synced = 0;
  let duplicates = 0;
  let failed = 0;
  for (const item of items) {
    if (item.syncStatus === "synced" || item.syncStatus === "duplicate") continue;
    if (me?.org?.id && item.orgId && me.org.id !== item.orgId) {
      await updateQueueItem(item.localId, { syncStatus: "needs_review", lastError: "Organisation mismatch." });
      failed += 1;
      continue;
    }
    await updateQueueItem(item.localId, { syncStatus: "syncing", lastError: "" });
    try {
      const body = {
        fullName: item.data.fullName || "Unnamed prospect",
        title: item.data.title || "",
        company: item.data.company || "",
        email: item.data.email || "",
        phone: item.data.phone || "",
        linkedinUrl: item.data.linkedinUrl || "",
        industry: item.data.industry || "",
        city: item.data.location || "",
        source: "Chrome extension offline capture",
        tags: [],
      };
      const r = await api.post<{ id: string; item: any }>("/crm/contacts", body);
      await updateQueueItem(item.localId, { syncStatus: "synced", serverId: r.id, lastError: "" });
      synced += 1;
    } catch (e: any) {
      if (e?.code === "DUPLICATE") {
        await updateQueueItem(item.localId, {
          syncStatus: "duplicate",
          serverId: e.details?.duplicate?.id || "",
          lastError: "Duplicate detected in CRM.",
        });
        duplicates += 1;
      } else {
        await updateQueueItem(item.localId, {
          syncStatus: "failed",
          retryCount: item.retryCount + 1,
          lastError: e?.message || "Sync failed",
        });
        failed += 1;
      }
    }
  }
  return { synced, duplicates, failed };
}
