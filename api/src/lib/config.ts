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

export interface PartnerTierDef {
  id: string;
  name: string;
  minApprovedLeads: number;
  minUnlocks: number;
  commissionBps: number;
}

export interface ReferralConfig {
  enabled: boolean;
  defaultCommissionBps: number;
  tiers: PartnerTierDef[];
  categoryRates: Record<string, number>;
  minCommissionUnits: number;
  maxCommissionUnits: number | null;
  allowFractionalCredits: boolean;
  creditToInrPaise: number;
  minWithdrawalPaise: number;
  commissionApprovalRequired: boolean;
  dataSourceNotice: string;
  // Customer acquisition (referral purchase) commission settings.
  customerReferralEnabled: boolean;
  customerReferralRateBps: number;
  customerReferralRecurringEnabled: boolean;
  customerReferralEligibilityDays: number;
  customerReferralApprovalRequired: boolean;
  customerReferralRatesByType: Record<string, number>;
  customerReferralRecurringDurationMonths: number;
  customerReferralMaxRenewals: number;
}

export const DEFAULT_REFERRAL_CONFIG: ReferralConfig = {
  enabled: true,
  defaultCommissionBps: 2000,
  tiers: [
    { id: "starter", name: "Starter", minApprovedLeads: 0, minUnlocks: 0, commissionBps: 2000 },
    { id: "silver", name: "Silver", minApprovedLeads: 10, minUnlocks: 5, commissionBps: 2500 },
    { id: "gold", name: "Gold", minApprovedLeads: 50, minUnlocks: 25, commissionBps: 3000 },
    { id: "platinum", name: "Platinum", minApprovedLeads: 100, minUnlocks: 100, commissionBps: 3500 },
  ],
  categoryRates: {},
  minCommissionUnits: 0,
  maxCommissionUnits: null,
  allowFractionalCredits: true,
  creditToInrPaise: 1000,
  minWithdrawalPaise: 50000,
  commissionApprovalRequired: true,
  dataSourceNotice:
    "Submit only business contact data that you collected lawfully for business purposes. Do not submit stolen, unlawfully obtained, misleading, personal or prohibited data. V-Base may reject, suspend or remove any lead and suspend the contributor account.",
  customerReferralEnabled: true,
  customerReferralRateBps: 1000,
  customerReferralRecurringEnabled: false,
  customerReferralEligibilityDays: 365,
  customerReferralApprovalRequired: true,
  customerReferralRatesByType: {},
  customerReferralRecurringDurationMonths: 12,
  customerReferralMaxRenewals: 12,
};

export function mergeReferralConfig(input: Partial<ReferralConfig> | undefined | null): ReferralConfig {
  const src = input || {};
  const int = (v: unknown, fallback: number, min: number, max: number) => {
    const n = typeof v === "number" ? Math.round(v) : Number.NaN;
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  const tiers =
    Array.isArray(src.tiers) && src.tiers.length > 0
      ? src.tiers.map((t, i) => ({
          id: String(t?.id || `tier-${i + 1}`).trim().slice(0, 40),
          name: String(t?.name || t?.id || `Tier ${i + 1}`).trim().slice(0, 80),
          minApprovedLeads: int(t?.minApprovedLeads, 0, 0, 1_000_000),
          minUnlocks: int(t?.minUnlocks, 0, 0, 1_000_000),
          commissionBps: int(t?.commissionBps, DEFAULT_REFERRAL_CONFIG.defaultCommissionBps, 0, 10_000),
        }))
      : DEFAULT_REFERRAL_CONFIG.tiers.map((t) => ({ ...t }));
  const categoryRates: Record<string, number> = {};
  if (src.categoryRates && typeof src.categoryRates === "object") {
    for (const [k, v] of Object.entries(src.categoryRates)) {
      const n = typeof v === "number" ? Math.round(v) : Number.NaN;
      if (k.trim() && Number.isFinite(n)) categoryRates[k.trim().slice(0, 80)] = Math.min(10_000, Math.max(0, n));
    }
  }
  const max = src.maxCommissionUnits === null ? null : src.maxCommissionUnits === undefined ? DEFAULT_REFERRAL_CONFIG.maxCommissionUnits : int(src.maxCommissionUnits, 0, 0, 100_000_000);
  return {
    ...DEFAULT_REFERRAL_CONFIG,
    ...src,
    enabled: src.enabled !== false,
    defaultCommissionBps: int(src.defaultCommissionBps, DEFAULT_REFERRAL_CONFIG.defaultCommissionBps, 0, 10_000),
    tiers,
    categoryRates,
    minCommissionUnits: int(src.minCommissionUnits, DEFAULT_REFERRAL_CONFIG.minCommissionUnits, 0, 100_000_000),
    maxCommissionUnits: max,
    allowFractionalCredits: src.allowFractionalCredits !== false,
    creditToInrPaise: int(src.creditToInrPaise, DEFAULT_REFERRAL_CONFIG.creditToInrPaise, 1, 100_000_000),
    minWithdrawalPaise: int(src.minWithdrawalPaise, DEFAULT_REFERRAL_CONFIG.minWithdrawalPaise, 0, 1_000_000_000),
    commissionApprovalRequired: src.commissionApprovalRequired !== false,
    dataSourceNotice: String(src.dataSourceNotice ?? DEFAULT_REFERRAL_CONFIG.dataSourceNotice).slice(0, 2000),
    customerReferralEnabled: src.customerReferralEnabled !== false,
    customerReferralRateBps: int(src.customerReferralRateBps, DEFAULT_REFERRAL_CONFIG.customerReferralRateBps, 0, 10_000),
    customerReferralRecurringEnabled: src.customerReferralRecurringEnabled === true,
    customerReferralEligibilityDays: int(src.customerReferralEligibilityDays, DEFAULT_REFERRAL_CONFIG.customerReferralEligibilityDays, 0, 3650),
    customerReferralApprovalRequired: src.customerReferralApprovalRequired !== false,
    customerReferralRecurringDurationMonths: int(src.customerReferralRecurringDurationMonths, DEFAULT_REFERRAL_CONFIG.customerReferralRecurringDurationMonths, 0, 120),
    customerReferralMaxRenewals: int(src.customerReferralMaxRenewals, DEFAULT_REFERRAL_CONFIG.customerReferralMaxRenewals, 0, 1000),
    customerReferralRatesByType:
      src.customerReferralRatesByType && typeof src.customerReferralRatesByType === "object"
        ? (() => {
            const out: Record<string, number> = {};
            for (const [k, v] of Object.entries(src.customerReferralRatesByType as Record<string, unknown>)) {
              const n = typeof v === "number" ? Math.round(v) : Number.NaN;
              if (k.trim() && Number.isFinite(n)) out[k.trim().slice(0, 40)] = Math.min(10_000, Math.max(0, n));
            }
            return out;
          })()
        : {},
  };
}

export type ContactField = "fullName" | "email" | "phone" | "linkedin";
export const CONTACT_FIELDS: ContactField[] = ["fullName", "email", "phone", "linkedin"];
export type FieldPrices = Record<ContactField, number>;
export const DEFAULT_FIELD_PRICES: FieldPrices = { fullName: 1, email: 2, phone: 3, linkedin: 1 };

export interface FreePlanConfig {
  enabled: boolean;
  monthlyCredits: number;
  seats: number;
  savedLeads: number;
  searchLimitPerDay: number;
  unlockLimitPerDay: number;
}

export const DEFAULT_FREE_PLAN: FreePlanConfig = {
  enabled: true,
  monthlyCredits: 20,
  seats: 2,
  savedLeads: 50,
  searchLimitPerDay: 100,
  unlockLimitPerDay: 25,
};

export function mergeFieldPrices(input: Partial<FieldPrices> | undefined | null): FieldPrices {
  const out: FieldPrices = { ...DEFAULT_FIELD_PRICES };
  if (!input) return out;
  for (const f of CONTACT_FIELDS) {
    const n = typeof input[f] === "number" ? Math.round(input[f] as number) : Number.NaN;
    if (Number.isFinite(n)) out[f] = Math.min(10000, Math.max(0, n));
  }
  return out;
}

export function mergeFreePlan(input: Partial<FreePlanConfig> | undefined | null): FreePlanConfig {
  const src = input || {};
  const num = (v: unknown, fallback: number, min: number, max: number) => {
    const n = typeof v === "number" ? Math.round(v) : Number.NaN;
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
  };
  return {
    enabled: src.enabled !== false,
    monthlyCredits: num(src.monthlyCredits, DEFAULT_FREE_PLAN.monthlyCredits, 0, 100000),
    seats: num(src.seats, DEFAULT_FREE_PLAN.seats, 1, 1000),
    savedLeads: num(src.savedLeads, DEFAULT_FREE_PLAN.savedLeads, 0, 100000),
    searchLimitPerDay: num(src.searchLimitPerDay, DEFAULT_FREE_PLAN.searchLimitPerDay, 1, 100000),
    unlockLimitPerDay: num(src.unlockLimitPerDay, DEFAULT_FREE_PLAN.unlockLimitPerDay, 1, 100000),
  };
}

// Free-plan credits reset on the first day of each UTC month. Returns the next reset date.
export function nextMonthlyResetIso(now = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString();
}

export function fieldPriceFor(config: PlatformConfig, field: ContactField): number {
  const price = config.fieldPrices[field];
  return Math.max(0, Math.round(typeof price === "number" ? price : DEFAULT_FIELD_PRICES[field]));
}

export type EnrichField =
  | "email"
  | "phone"
  | "linkedin"
  | "website"
  | "company"
  | "jobTitle"
  | "location"
  | "industry"
  | "companySize";
export const ENRICH_FIELDS: EnrichField[] = ["email", "phone", "linkedin", "website", "company", "jobTitle", "location", "industry", "companySize"];
export type EnrichFieldPrices = Record<EnrichField, number>;
export const DEFAULT_ENRICH_PRICES: EnrichFieldPrices = {
  email: 2,
  phone: 3,
  linkedin: 1,
  website: 1,
  company: 1,
  jobTitle: 1,
  location: 1,
  industry: 1,
  companySize: 1,
};
export type EnrichVerificationPolicy = "format_valid" | "verified_only";
export interface EnrichmentConfig {
  fieldPrices: EnrichFieldPrices;
  verificationPolicy: EnrichVerificationPolicy;
}
export const DEFAULT_ENRICHMENT: EnrichmentConfig = {
  fieldPrices: { ...DEFAULT_ENRICH_PRICES },
  verificationPolicy: "format_valid",
};
export function mergeEnrichmentConfig(input: Partial<EnrichmentConfig> | undefined | null): EnrichmentConfig {
  const src = input || {};
  const out: EnrichmentConfig = { fieldPrices: { ...DEFAULT_ENRICH_PRICES }, verificationPolicy: "format_valid" };
  const prices = (src.fieldPrices || {}) as Partial<EnrichFieldPrices>;
  for (const f of ENRICH_FIELDS) {
    const n = typeof prices[f] === "number" ? (prices[f] as number) : Number.NaN;
    if (Number.isFinite(n)) out.fieldPrices[f] = Math.min(10000, Math.max(0, Math.round(n)));
  }
  out.verificationPolicy = src.verificationPolicy === "verified_only" ? "verified_only" : "format_valid";
  return out;
}
export function enrichPriceFor(config: PlatformConfig, field: EnrichField): number {
  return Math.max(0, Math.round(config.enrichment.fieldPrices[field] ?? DEFAULT_ENRICH_PRICES[field]));
}

export interface FestivalThemeConfig {
  themeId: string;
  bannerText: string;
}

export const DEFAULT_FESTIVAL_THEME: FestivalThemeConfig = {
  themeId: "default",
  bannerText: "",
};

export interface PlatformConfig {
  companyName: string;
  supportEmail: string;
  supportHours: string;
  unlockCost: number;
  fieldPrices: FieldPrices;
  freePlan: FreePlanConfig;
  enrichment: EnrichmentConfig;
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
  referral: ReferralConfig;
  festivalTheme: FestivalThemeConfig;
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
  fieldPrices: { ...DEFAULT_FIELD_PRICES },
  freePlan: { ...DEFAULT_FREE_PLAN },
  enrichment: { ...DEFAULT_ENRICHMENT, fieldPrices: { ...DEFAULT_ENRICH_PRICES } },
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
  referral: DEFAULT_REFERRAL_CONFIG,
  festivalTheme: { ...DEFAULT_FESTIVAL_THEME },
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
    fieldPrices: mergeFieldPrices(data.fieldPrices),
    freePlan: mergeFreePlan(data.freePlan),
    enrichment: mergeEnrichmentConfig(data.enrichment),
    referral: mergeReferralConfig(data.referral),
    festivalTheme: {
      ...DEFAULT_FESTIVAL_THEME,
      ...(data.festivalTheme && typeof data.festivalTheme === "object" ? data.festivalTheme : {}),
    },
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
    fieldPrices: config.fieldPrices,
    freePlan: config.freePlan,
    enrichment: config.enrichment,
    starterCredits: config.starterCredits,
    packages: config.packages.filter((p) => p.active !== false),
    modules: config.modules,
    announcements: config.announcements.filter((a) => a.active),
    maintenance: config.maintenance,
    legal: config.legal,
    paymentMode: config.paymentMode,
    festivalTheme: config.festivalTheme,
    referral: {
      enabled: config.referral.enabled,
      defaultCommissionBps: config.referral.defaultCommissionBps,
      tiers: config.referral.tiers,
      categoryRates: config.referral.categoryRates,
      minCommissionUnits: config.referral.minCommissionUnits,
      maxCommissionUnits: config.referral.maxCommissionUnits,
      allowFractionalCredits: config.referral.allowFractionalCredits,
      creditToInrPaise: config.referral.creditToInrPaise,
      minWithdrawalPaise: config.referral.minWithdrawalPaise,
      commissionApprovalRequired: config.referral.commissionApprovalRequired,
      dataSourceNotice: config.referral.dataSourceNotice,
      customerReferralEnabled: config.referral.customerReferralEnabled,
      customerReferralRateBps: config.referral.customerReferralRateBps,
      customerReferralRecurringEnabled: config.referral.customerReferralRecurringEnabled,
      customerReferralEligibilityDays: config.referral.customerReferralEligibilityDays,
      customerReferralApprovalRequired: config.referral.customerReferralApprovalRequired,
      customerReferralRatesByType: config.referral.customerReferralRatesByType,
      customerReferralRecurringDurationMonths: config.referral.customerReferralRecurringDurationMonths,
      customerReferralMaxRenewals: config.referral.customerReferralMaxRenewals,
    },
  };
}
