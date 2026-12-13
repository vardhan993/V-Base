/**
 * Convex client for the SPA.
 *
 * The app reads REST by default. When `VITE_CONVEX_URL` is set at build time
 * (see docs/CONVEX.md) the AI CRM page reads the same data from Convex instead,
 * without a React provider: `ConvexHttpClient` needs no context.
 */
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import type { Lead, QualitySummary } from "@/lib/types";

const rawUrl = (import.meta.env.VITE_CONVEX_URL as string | undefined)?.trim();

/** Deployment URL, or "" when the app should use REST. */
export const convexUrl = rawUrl ? rawUrl.replace(/\/$/, "") : "";

/** True when this build should read the AI CRM page from Convex. */
export const convexEnabled = Boolean(convexUrl);

/**
 * Access key for the Convex functions. Set the same value here and in the
 * Convex environment (`VBASE_CONVEX_ACCESS_KEY`).
 */
export const convexAccessKey =
  (import.meta.env.VITE_CONVEX_ACCESS_KEY as string | undefined)?.trim() || "";

let client: ConvexHttpClient | null = null;

function getClient(): ConvexHttpClient {
  if (!client) client = new ConvexHttpClient(convexUrl);
  return client;
}

export interface TrendRow {
  period: string | null;
  count: number;
  avg_score: number;
  avg_quality: number;
}

export interface ReviewContact {
  id: number | string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  data_quality_score?: number;
}

export interface AiCrmDashboard {
  leads: Lead[];
  quality: QualitySummary;
  trends: TrendRow[];
  reviewContacts: ReviewContact[];
  duplicatesAvailable: boolean;
}

export interface AiCrmFilters {
  lifecycleStage?: string;
  leadStatus?: string;
  minScore?: number;
  ownerId?: number;
}

/** Everything the AI CRM page renders, in one round trip. */
export async function fetchAiCrmDashboard(filters: AiCrmFilters = {}): Promise<AiCrmDashboard> {
  const result = await getClient().query(api.ai.dashboard, {
    ...filters,
    limit: 25,
    accessKey: convexAccessKey,
  });
  return result as unknown as AiCrmDashboard;
}

/** Mark a lead won or lost. `convexId` is the row id returned with each lead. */
export async function markConvexOutcome(convexId: string, outcome: "won" | "lost"): Promise<void> {
  await getClient().mutation(api.leads.setOutcome, {
    id: convexId as never,
    outcome,
    accessKey: convexAccessKey,
  });
}

/** Recompute every stored lead score after a rule change. */
export async function rescoreConvexLeads(): Promise<{ scored: number }> {
  return (await getClient().mutation(api.leads.rescore, {
    accessKey: convexAccessKey,
  })) as { scored: number };
}
