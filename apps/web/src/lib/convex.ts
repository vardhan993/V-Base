/**
 * Convex client for the SPA.
 *
 * The app reads REST by default. When `VITE_CONVEX_URL` is set at build time
 * (see docs/CONVEX.md) the AI CRM page reads the same data from Convex instead,
 * without a React provider: `ConvexHttpClient` needs no context.
 */
import { ConvexHttpClient } from "convex/browser";
import { api } from "../../convex/_generated/api";
import { api as restApi } from "@/lib/api";
import type { Lead, QualitySummary } from "@/lib/types";

const rawUrl = (import.meta.env.VITE_CONVEX_URL as string | undefined)?.trim();

/** Deployment URL, or "" when the app should use REST. */
export const convexUrl = rawUrl ? rawUrl.replace(/\/$/, "") : "";

/** True when this build should read the AI CRM page from Convex. */
export const convexEnabled = Boolean(convexUrl);

let client: ConvexHttpClient | null = null;

function getClient(): ConvexHttpClient {
  if (!client) client = new ConvexHttpClient(convexUrl);
  return client;
}

/**
 * Signed token for the Convex functions, minted by the REST API for the user
 * who is signed in. Nothing secret ships in the bundle any more.
 *
 * The token lasts five minutes, so one is reused until shortly before it runs
 * out; a rejected call clears it, and the next call asks for a fresh one.
 */
let cachedToken: { value: string; expiresAt: number } | null = null;

async function getConvexToken(): Promise<string> {
  if (cachedToken && cachedToken.expiresAt > Date.now()) return cachedToken.value;
  const response = await restApi.get<{ token: string; expires_in: number }>("/auth/convex-token");
  const lifetime = Math.max(0, (response.expires_in ?? 300) - 20) * 1000;
  cachedToken = { value: response.token, expiresAt: Date.now() + lifetime };
  return response.token;
}

/**
 * Run a Convex call with the current token. A call the server rejects gets one
 * retry with a new token, so an expiry in the middle of a load is invisible.
 */
async function withToken<T>(call: (token: string) => Promise<T>): Promise<T> {
  try {
    return await call(await getConvexToken());
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/sign in again|token expired|Not allowed/i.test(message)) throw error;
    cachedToken = null;
    return await call(await getConvexToken());
  }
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
  trends: TrendRow[];
  reviewContacts: ReviewContact[];
  duplicatesAvailable: boolean;
}

type ContactCounts = QualitySummary["contacts"];
type CompanyCounts = QualitySummary["companies"];

function addContacts(a: ContactCounts, b: ContactCounts): ContactCounts {
  return {
    total: a.total + b.total,
    with_email: a.with_email + b.with_email,
    with_phone: a.with_phone + b.with_phone,
    with_linkedin: a.with_linkedin + b.with_linkedin,
    with_company: a.with_company + b.with_company,
    invalid_email: a.invalid_email + b.invalid_email,
    phone_missing_country_code: a.phone_missing_country_code + b.phone_missing_country_code,
    missing_job_title: a.missing_job_title + b.missing_job_title,
    missing_phone: a.missing_phone + b.missing_phone,
    missing_linkedin: a.missing_linkedin + b.missing_linkedin,
    stale: a.stale + b.stale,
  };
}

function addCompanies(a: CompanyCounts, b: CompanyCounts): CompanyCounts {
  return {
    total: a.total + b.total,
    missing_domain: a.missing_domain + b.missing_domain,
    missing_website: a.missing_website + b.missing_website,
    missing_linkedin: a.missing_linkedin + b.missing_linkedin,
    stale: a.stale + b.stale,
  };
}

const EMPTY_CONTACTS: ContactCounts = {
  total: 0,
  with_email: 0,
  with_phone: 0,
  with_linkedin: 0,
  with_company: 0,
  invalid_email: 0,
  phone_missing_country_code: 0,
  missing_job_title: 0,
  missing_phone: 0,
  missing_linkedin: 0,
  stale: 0,
};

const EMPTY_COMPANIES: CompanyCounts = {
  total: 0,
  missing_domain: 0,
  missing_website: 0,
  missing_linkedin: 0,
  stale: 0,
};

/** One page of quality counts, as the Convex queries return it. */
type QualityPage<T> = { counts: T; isDone: boolean; nextCursor: string };

/**
 * Exact quality totals. One Convex call may read about 32k documents and the
 * workspace holds more contacts than that, so the counts come back one page at
 * a time and are added up here.
 */
export async function fetchQualitySummary(): Promise<QualitySummary> {
  const client = getClient();
  let contacts = EMPTY_CONTACTS;
  let cursor: string | undefined;
  for (;;) {
    const pageCursor = cursor;
    const page: QualityPage<ContactCounts> = await withToken(
      (token) =>
        client.query(api.ai.contactQualityPage, {
          token,
          cursor: pageCursor,
        }) as Promise<QualityPage<ContactCounts>>,
    );
    contacts = addContacts(contacts, page.counts as ContactCounts);
    if (page.isDone) break;
    cursor = page.nextCursor;
  }

  let companies = EMPTY_COMPANIES;
  cursor = undefined;
  for (;;) {
    const pageCursor = cursor;
    const page: QualityPage<CompanyCounts> = await withToken(
      (token) =>
        client.query(api.ai.companyQualityPage, {
          token,
          cursor: pageCursor,
        }) as Promise<QualityPage<CompanyCounts>>,
    );
    companies = addCompanies(companies, page.counts as CompanyCounts);
    if (page.isDone) break;
    cursor = page.nextCursor;
  }

  return { contacts, companies };
}

export interface AiCrmFilters {
  lifecycleStage?: string;
  leadStatus?: string;
  minScore?: number;
  ownerId?: number;
}

/** Everything the AI CRM page renders, in one round trip. */
export async function fetchAiCrmDashboard(filters: AiCrmFilters = {}): Promise<AiCrmDashboard> {
  const result = await withToken((token) =>
    getClient().query(api.ai.dashboard, {
      ...filters,
      limit: 25,
      token,
    }),
  );
  return result as unknown as AiCrmDashboard;
}

/** Mark a lead won or lost. `convexId` is the row id returned with each lead. */
export async function markConvexOutcome(convexId: string, outcome: "won" | "lost"): Promise<void> {
  await withToken((token) =>
    getClient().mutation(api.leads.setOutcome, {
      id: convexId as never,
      outcome,
      token,
    }),
  );
}

/** Recompute every stored lead score after a rule change. */
export async function rescoreConvexLeads(): Promise<{ scored: number }> {
  return (await withToken((token) =>
    getClient().mutation(api.leads.rescore, { token }),
  )) as unknown as { scored: number };
}
