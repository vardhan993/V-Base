import type { Env } from "../env";
import { getDoc } from "./firebase";

export interface PackageDef {
  id: string;
  name: string;
  price: number;
  currency: string;
  credits: number;
  validityDays: number;
  seats: number;
  exportAllowed: boolean;
  bulkUnlockAllowed: boolean;
  supportLevel: string;
  extraCreditPrice: number;
  features: string[];
  popular?: boolean;
  active?: boolean;
}

export interface Announcement {
  id: string;
  title: string;
  body: string;
  level: "info" | "warning" | "success";
  active: boolean;
  createdAt: string;
}

export interface LegalDoc {
  title: string;
  body: string;
  updatedAt: string;
}

export interface PlatformConfig {
  companyName: string;
  supportEmail: string;
  supportHours: string;
  unlockCost: number;
  categoryCosts: Record<string, number>;
  starterCredits: number;
  starterPlanId: string;
  packages: PackageDef[];
  searchLimitPerDay: number;
  unlockLimitPerDay: number;
  exportLimitPerDay: number;
  bulkUnlockMax: number;
  maxPageSize: number;
  modules: Record<string, boolean>;
  announcements: Announcement[];
  maintenance: { enabled: boolean; message: string };
  legal: Record<string, LegalDoc>;
  paymentMode: "manual";
  supportNote: string;
  updatedAt: string;
}

export const DEFAULT_PACKAGES: PackageDef[] = [
  {
    id: "starter",
    name: "Starter",
    price: 999,
    currency: "INR",
    credits: 100,
    validityDays: 365,
    seats: 2,
    exportAllowed: false,
    bulkUnlockAllowed: false,
    supportLevel: "Email support",
    extraCreditPrice: 12,
    features: ["100 prospect unlocks", "2 user seats", "Masked prospect search", "Core CRM", "No exports"],
  },
  {
    id: "growth",
    name: "Growth",
    price: 2999,
    currency: "INR",
    credits: 350,
    validityDays: 365,
    seats: 5,
    exportAllowed: true,
    bulkUnlockAllowed: false,
    supportLevel: "Priority email support",
    extraCreditPrice: 10,
    features: ["350 prospect unlocks", "5 user seats", "Core CRM + pipeline", "CSV exports", "Saved searches"],
    popular: true,
  },
  {
    id: "professional",
    name: "Professional",
    price: 5999,
    currency: "INR",
    credits: 800,
    validityDays: 365,
    seats: 10,
    exportAllowed: true,
    bulkUnlockAllowed: true,
    supportLevel: "Priority support",
    extraCreditPrice: 8,
    features: ["800 prospect unlocks", "10 user seats", "Bulk unlock", "CSV + JSON backups", "Automation rules"],
  },
  {
    id: "business",
    name: "Business",
    price: 11999,
    currency: "INR",
    credits: 1800,
    validityDays: 365,
    seats: 25,
    exportAllowed: true,
    bulkUnlockAllowed: true,
    supportLevel: "Dedicated support",
    extraCreditPrice: 7,
    features: ["1,800 prospect unlocks", "25 user seats", "Bulk unlock", "Full exports", "Priority support"],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    price: 29999,
    currency: "INR",
    credits: 5000,
    validityDays: 365,
    seats: 100,
    exportAllowed: true,
    bulkUnlockAllowed: true,
    supportLevel: "Dedicated support",
    extraCreditPrice: 6,
    features: ["5,000 prospect unlocks", "100 user seats", "Bulk unlock", "Full exports", "Custom onboarding"],
  },
];

export const DEFAULT_CONFIG: PlatformConfig = {
  companyName: "V-Base",
  supportEmail: "",
  supportHours: "",
  unlockCost: 5,
  categoryCosts: {},
  starterCredits: 20,
  starterPlanId: "starter",
  packages: DEFAULT_PACKAGES,
  searchLimitPerDay: 500,
  unlockLimitPerDay: 250,
  exportLimitPerDay: 25,
  bulkUnlockMax: 25,
  maxPageSize: 50,
  modules: {
    prospects: true,
    crm: true,
    pipeline: true,
    tasks: true,
    exports: true,
    bulkUnlock: true,
    support: true,
  },
  announcements: [],
  maintenance: { enabled: false, message: "" },
  legal: {
    privacy: {
      title: "Privacy Policy",
      body: "Template text. Replace with a policy reviewed for your jurisdiction before launch. V-Base stores account, workspace and CRM data in Cloud Firestore, and processes prospect contact details only through the secured API. Protected contact details are released only after a successful credit unlock.",
      updatedAt: "2026-01-01",
    },
    terms: {
      title: "Terms of Service",
      body: "Template text. Replace with terms reviewed for your jurisdiction before launch. Credits are prepaid and consumed when a workspace unlocks a prospect. An already unlocked prospect is not charged again for the same workspace.",
      updatedAt: "2026-01-01",
    },
    acceptableUse: {
      title: "Acceptable Use Policy",
      body: "Template text. Customers must not scrape, resell or redistribute prospect data, must honour opt-out requests, and must follow applicable outreach and privacy laws.",
      updatedAt: "2026-01-01",
    },
    refund: {
      title: "Refund Policy",
      body: "Template text. Credits are credited manually after payment verification. State your refund rules here before launch.",
      updatedAt: "2026-01-01",
    },
    dataHandling: {
      title: "Data Handling",
      body: "Template text. Workspace data is isolated per organization. Backups are application-level CSV/JSON exports that an authorized workspace administrator downloads and stores securely.",
      updatedAt: "2026-01-01",
    },
  },
  paymentMode: "manual",
  supportNote: "",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

export async function getConfig(env: Env): Promise<PlatformConfig> {
  const doc = await getDoc(env, "settings/platform");
  if (!doc) return DEFAULT_CONFIG;
  const data = doc.data as Partial<PlatformConfig>;
  return {
    ...DEFAULT_CONFIG,
    ...data,
    packages: Array.isArray(data.packages) && data.packages.length > 0 ? data.packages : DEFAULT_CONFIG.packages,
    modules: { ...DEFAULT_CONFIG.modules, ...(data.modules || {}) },
    legal: { ...DEFAULT_CONFIG.legal, ...(data.legal || {}) },
    maintenance: { ...DEFAULT_CONFIG.maintenance, ...(data.maintenance || {}) },
    categoryCosts: data.categoryCosts || {},
  };
}

export function unlockCostFor(config: PlatformConfig, category?: string): number {
  if (category && typeof config.categoryCosts[category] === "number") {
    return Math.max(0, Math.round(config.categoryCosts[category]));
  }
  return Math.max(0, Math.round(config.unlockCost));
}

export function publicConfig(config: PlatformConfig) {
  return {
    companyName: config.companyName,
    supportEmail: config.supportEmail,
    supportHours: config.supportHours,
    supportNote: config.supportNote,
    unlockCost: config.unlockCost,
    starterCredits: config.starterCredits,
    packages: config.packages.filter((p) => p.active !== false),
    modules: config.modules,
    announcements: config.announcements.filter((a) => a.active),
    maintenance: config.maintenance,
    legal: config.legal,
    paymentMode: config.paymentMode,
  };
}
