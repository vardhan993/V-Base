/** Types for the enterprise CRM API. Mirrors the JSON the backend returns. */

export interface PipelineStage {
  id: number;
  name: string;
  position: number;
  probability: number;
  is_won: boolean;
  is_lost: boolean;
  required_fields: string[];
  opportunity_count?: number;
  pipeline_value?: number;
}

export interface Pipeline {
  id: number;
  name: string;
  description?: string | null;
  is_default: boolean;
  is_active: boolean;
  stages: PipelineStage[];
  opportunity_count: number;
  pipeline_value: number;
}

export interface Opportunity {
  id: number;
  name: string;
  account_id?: number | null;
  account_name?: string | null;
  primary_contact_id?: number | null;
  primary_contact_name?: string | null;
  owner_id?: number | null;
  owner_name?: string | null;
  pipeline_id: number;
  pipeline_name?: string | null;
  stage_id: number;
  stage_name?: string | null;
  stage_is_won?: boolean;
  stage_is_lost?: boolean;
  amount: number;
  currency: string;
  probability: number;
  weighted_value: number;
  expected_close_date?: string | null;
  status: "open" | "won" | "lost";
  lead_source?: string | null;
  campaign?: string | null;
  next_action?: string | null;
  next_action_at?: string | null;
  competitors: string[];
  notes?: string | null;
  loss_reason?: string | null;
  closed_at?: string | null;
  overdue_close?: boolean;
  days_stalled?: number;
  is_archived: boolean;
}

export interface Activity {
  id: number;
  type: "task" | "call" | "meeting" | "email" | "note" | "follow_up";
  title: string;
  description?: string | null;
  status: "open" | "in_progress" | "completed" | "cancelled";
  priority: string;
  outcome?: string | null;
  due_at?: string | null;
  start_at?: string | null;
  end_at?: string | null;
  completed_at?: string | null;
  reminder_at?: string | null;
  recurrence: "none" | "daily" | "weekly" | "monthly";
  owner_id?: number | null;
  owner_name?: string | null;
  lead_id?: number | null;
  lead_name?: string | null;
  contact_id?: number | null;
  contact_name?: string | null;
  company_id?: number | null;
  company_name?: string | null;
  opportunity_id?: number | null;
  opportunity_name?: string | null;
  source: string;
  overdue: boolean;
}

export interface Product {
  id: number;
  name: string;
  sku?: string | null;
  description?: string | null;
  unit_price: number;
  currency: string;
  tax_rate: number;
  billing_type: string;
  is_active: boolean;
}

export interface QuoteLine {
  id: number;
  product_id?: number | null;
  description: string;
  quantity: number;
  unit_price: number;
  discount_pct: number;
  tax_rate: number;
  line_total: number;
}

export interface Quote {
  id: number;
  quote_number: string;
  opportunity_id?: number | null;
  opportunity_name?: string | null;
  account_id?: number | null;
  account_name?: string | null;
  contact_id?: number | null;
  contact_name?: string | null;
  status: "draft" | "sent" | "accepted" | "declined" | "expired";
  currency: string;
  valid_until?: string | null;
  subtotal: number;
  discount_total: number;
  tax_total: number;
  total: number;
  notes?: string | null;
  terms?: string | null;
  items: QuoteLine[];
}

export interface AutomationRule {
  id: number;
  name: string;
  description?: string | null;
  trigger: string;
  conditions: { field: string; op: string; value?: unknown }[];
  actions: { type: string; params?: Record<string, unknown> }[];
  is_active: boolean;
  run_once_per_record: boolean;
  max_runs_per_day: number;
  last_run_at?: string | null;
}

export interface AutomationRun {
  id: number;
  rule_id: number;
  rule_name?: string | null;
  trigger: string;
  entity_type?: string | null;
  entity_id?: number | null;
  status: "success" | "failed" | "skipped";
  actions_executed: { type: string; [key: string]: unknown }[];
  error?: string | null;
  started_at?: string | null;
}

export interface Segment {
  id: number;
  name: string;
  description?: string | null;
  entity: string;
  definition: { match?: "all" | "any"; rules?: { field: string; op: string; value?: unknown }[] };
  count?: number;
  is_shared: boolean;
}

export interface AccessInfo {
  user_id: number;
  role: "admin" | "manager" | "rep";
  team?: string | null;
  is_superuser: boolean;
  sees_all_records: boolean;
  permissions: string[];
}

export interface DashboardData {
  role: string;
  owner_filter?: number | null;
  counts: Record<string, number>;
  new: { today: Record<string, number>; week: Record<string, number>; month: Record<string, number> };
  leads: {
    by_source: { label: string; value: number }[];
    by_industry: { label: string; value: number }[];
    by_country: { label: string; value: number }[];
    by_lifecycle_stage: { label: string; value: number }[];
    funnel: { from: string; to: string; from_count: number; to_count: number; rate: number | null }[];
    converted: number;
    conversion_rate: number | null;
    converted_with_opportunity: number;
  };
  pipeline: {
    open_count: number;
    pipeline_value: number;
    weighted_forecast: number;
    won_count: number;
    won_value: number;
    lost_count: number;
    lost_value: number;
    average_deal_size: number;
  };
  opportunities: { overdue_close: number; stalled_21d: number };
  activities: {
    upcoming: number;
    by_type: Record<string, number>;
    due_today: number;
    overdue: number;
    completed_30d: number;
  };
  coverage: Record<string, number>;
  quality: Record<string, number>;
  recent_activity: {
    id: number;
    action: string;
    description?: string | null;
    actor?: string | null;
    entity_type?: string | null;
    entity_id?: number | null;
    created_at?: string | null;
  }[];
  recent_views: { entity_type: string; entity_id: number; label?: string | null; is_pinned: boolean; last_viewed_at?: string | null }[];
  pinned: { entity_type: string; entity_id: number; label?: string | null }[];
  sales_performance: {
    user_id: number;
    name: string;
    open_deals: number;
    pipeline_value: number;
    weighted_forecast: number;
  }[];
}

export interface ReportData {
  generated_at: string;
  filters: { start?: string | null; end?: string | null; owner_id?: number | null };
  definitions: Record<string, string>;
  lead_sources: {
    source: string;
    leads: number;
    converted: number;
    conversion_rate: number | null;
    avg_score: number;
  }[];
  lead_conversion: {
    stages: { stage: string; leads: number }[];
    lead_to_contact: number;
    lead_to_opportunity: number;
    total_leads: number;
  };
  pipeline_by_stage: {
    pipeline: string;
    stage: string;
    position: number;
    probability: number;
    /** One row per stage *and* currency: amounts are never added across currencies. */
    currency: string;
    deals: number;
    value: number;
    weighted: number;
  }[];
  won_lost: {
    won: { count: number; value: number };
    lost: { count: number; value: number };
    open: { count: number; value: number };
    /** The headline currency; the figures above are this currency only. */
    currency: string;
    by_currency: {
      currency: string;
      won: { count: number; value: number };
      lost: { count: number; value: number };
      open: { count: number; value: number };
    }[];
    mixed_currencies: boolean;
    win_rate: number | null;
    average_deal_size: number;
  };
  loss_reasons: { reason: string; currency: string; count: number; value: number }[];
  sales_cycle_days: number;
  activities: Record<string, Record<string, number>>;
  activity_by_owner: { user_id: number; name: string; activities: number }[];
  follow_up: { total: number; completed: number; completion_rate: number | null; overdue_now: number };
  account_engagement: { company_id: number; name: string; activities_90d: number; last_activity?: string | null }[];
  imports: { status: string; jobs: number; rows_added: number; rows_updated: number; rows_invalid: number }[];
  coverage: Record<string, number>;
  data_quality: Record<string, number>;
}

export function formatMoney(value: number, currency = "INR"): string {
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(value);
  } catch {
    return `${currency} ${Math.round(value).toLocaleString()}`;
  }
}

export function formatDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

export function formatDateTime(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
