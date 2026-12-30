import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type { Role } from "./types";

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatDate(value: unknown, withTime = false): string {
  if (!value) return "—";
  const d = new Date(String(value));
  if (Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit" } : {}),
  });
}

export function formatMoney(amount: number, currency = "INR"): string {
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

export function creditLabel(count: number): string {
  return `${count} credit${Number(count) === 1 ? "" : "s"}`;
}

// Removes plan features that repeat details already shown as separate rows
// (exports, bulk unlock, support level) so a plan card never lists them twice.
export function planExtraFeatures(p: { features: string[]; supportLevel?: string }): string[] {
  const support = String(p.supportLevel || "").trim().toLowerCase();
  return (p.features || []).filter((f) => {
    const s = String(f).trim().toLowerCase();
    if (!s) return false;
    if (s === "bulk unlock") return false;
    if (/\bexports?\b/.test(s)) return false;
    if (support && /support$/.test(s)) return false;
    return true;
  });
}

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  admin: "Administrator",
  manager: "Manager",
  sales: "Sales representative",
  viewer: "Read-only",
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: "Full access, billing, workspace closure, ownership transfer.",
  admin: "Manage team, settings, exports, CRM and credits requests.",
  manager: "Search, unlock, bulk unlock, export, full CRM access.",
  sales: "Search, unlock prospects, full CRM access. No exports.",
  viewer: "Read-only CRM and masked prospect search. No contact details.",
};

export function planLabel(planId: string): string {
  return planId ? planId.charAt(0).toUpperCase() + planId.slice(1) : "Starter";
}

export const LEAD_STATUSES = [
  "New",
  "Contacted",
  "Interested",
  "Qualified",
  "Meeting Scheduled",
  "Proposal Sent",
  "Converted",
  "Unqualified",
  "Nurture",
];

export const OPPORTUNITY_STAGES = [
  "New Opportunity",
  "Discovery",
  "Qualified",
  "Meeting",
  "Proposal",
  "Negotiation",
  "Won",
  "Lost",
];

export const TASK_TYPES = ["call", "email", "meeting", "follow_up", "note", "reminder"];
export const TASK_PRIORITIES = ["low", "normal", "high", "urgent"];
export const ACTIVITY_TYPES = ["call", "email", "meeting", "note", "follow_up"];
export const TICKET_CATEGORIES = [
  "Login and account access",
  "Credits and unlocks",
  "Prospect data",
  "Imports and exports",
  "CRM functionality",
  "Billing and payments",
  "Technical issues",
  "Feature requests",
];
export const TICKET_STATUSES = ["Open", "In Progress", "Waiting for Customer", "Resolved", "Closed"];
