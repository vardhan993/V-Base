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

// Commission share cap. The platform keeps at least half of every referred sale.
export const MAX_COMMISSION_BPS = 5000;

// Maximum INR value (paise) of one partner credit. Partners withdraw earnings at
// this rate, so it must stay below the sale price of every credit.
export const MAX_PARTNER_CREDIT_PAISE = 500;

// Minimum sale price per credit in rupees. At the 50% commission caps the
// platform keeps at least 50% of the sale and pays at most 50% of partner
// credit value on unlocks, so any sale price above MAX_PARTNER_CREDIT_PAISE
// stays profitable even when both commissions apply to the same credits.
export const MIN_CREDIT_SALE_PRICE = Math.ceil(MAX_PARTNER_CREDIT_PAISE + 1) / 100;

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
  creditToInrPaise: MAX_PARTNER_CREDIT_PAISE,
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
          commissionBps: int(t?.commissionBps, DEFAULT_REFERRAL_CONFIG.defaultCommissionBps, 0, MAX_COMMISSION_BPS),
        }))
      : DEFAULT_REFERRAL_CONFIG.tiers.map((t) => ({ ...t }));
  const categoryRates: Record<string, number> = {};
  if (src.categoryRates && typeof src.categoryRates === "object") {
    for (const [k, v] of Object.entries(src.categoryRates)) {
      const n = typeof v === "number" ? Math.round(v) : Number.NaN;
      if (k.trim() && Number.isFinite(n)) categoryRates[k.trim().slice(0, 80)] = Math.min(MAX_COMMISSION_BPS, Math.max(0, n));
    }
  }
  const max = src.maxCommissionUnits === null ? null : src.maxCommissionUnits === undefined ? DEFAULT_REFERRAL_CONFIG.maxCommissionUnits : int(src.maxCommissionUnits, 0, 0, 100_000_000);
  return {
    ...DEFAULT_REFERRAL_CONFIG,
    ...src,
    enabled: src.enabled !== false,
    defaultCommissionBps: int(src.defaultCommissionBps, DEFAULT_REFERRAL_CONFIG.defaultCommissionBps, 0, MAX_COMMISSION_BPS),
    tiers,
    categoryRates,
    minCommissionUnits: int(src.minCommissionUnits, DEFAULT_REFERRAL_CONFIG.minCommissionUnits, 0, 100_000_000),
    maxCommissionUnits: max,
    allowFractionalCredits: src.allowFractionalCredits !== false,
    creditToInrPaise: int(src.creditToInrPaise, DEFAULT_REFERRAL_CONFIG.creditToInrPaise, 1, MAX_PARTNER_CREDIT_PAISE),
    minWithdrawalPaise: int(src.minWithdrawalPaise, DEFAULT_REFERRAL_CONFIG.minWithdrawalPaise, 0, 1_000_000_000),
    commissionApprovalRequired: src.commissionApprovalRequired !== false,
    dataSourceNotice: String(src.dataSourceNotice ?? DEFAULT_REFERRAL_CONFIG.dataSourceNotice).slice(0, 2000),
    customerReferralEnabled: src.customerReferralEnabled !== false,
    customerReferralRateBps: int(src.customerReferralRateBps, DEFAULT_REFERRAL_CONFIG.customerReferralRateBps, 0, MAX_COMMISSION_BPS),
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
              if (k.trim() && Number.isFinite(n)) out[k.trim().slice(0, 40)] = Math.min(MAX_COMMISSION_BPS, Math.max(0, n));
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
  // Cap on active free workspaces that hold the free allowance.
  maxWorkspaces: number;
}

export const DEFAULT_FREE_PLAN: FreePlanConfig = {
  enabled: true,
  monthlyCredits: 50,
  seats: 3,
  savedLeads: 100,
  searchLimitPerDay: 200,
  unlockLimitPerDay: 50,
  maxWorkspaces: 500,
};

export function freePlanCredits(config: Pick<PlatformConfig, "freePlan" | "starterCredits">): number {
  const monthly = config.freePlan?.enabled !== false ? config.freePlan?.monthlyCredits : config.starterCredits;
  return Math.max(0, Math.round(Number(monthly) || 0));
}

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
    maxWorkspaces: num(src.maxWorkspaces, DEFAULT_FREE_PLAN.maxWorkspaces, 0, 100000),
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

export interface LegalEntityConfig {
  entityName: string;
  entityType: string;
  registrationNumber: string;
  address: string;
  contactEmail: string;
  jurisdiction: string;
}

export const DEFAULT_LEGAL_ENTITY: LegalEntityConfig = {
  entityName: "",
  entityType: "",
  registrationNumber: "",
  address: "",
  contactEmail: "",
  jurisdiction: "India",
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
  legalEntity: LegalEntityConfig;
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
    credits: 120,
    validityDays: 365,
    seats: 3,
    exportAllowed: false,
    bulkUnlockAllowed: false,
    supportLevel: "Email support",
    extraCreditPrice: 12,
    features: ["Masked prospect search", "Core CRM", "Saved searches", "No exports"],
  },
  {
    id: "growth",
    name: "Growth",
    price: 2999,
    currency: "INR",
    credits: 420,
    validityDays: 365,
    seats: 5,
    exportAllowed: true,
    bulkUnlockAllowed: false,
    supportLevel: "Priority email support",
    extraCreditPrice: 10,
    features: ["Core CRM + pipeline", "CSV exports", "Saved searches", "Priority email support"],
    popular: true,
  },
  {
    id: "professional",
    name: "Professional",
    price: 5999,
    currency: "INR",
    credits: 900,
    validityDays: 365,
    seats: 10,
    exportAllowed: true,
    bulkUnlockAllowed: true,
    supportLevel: "Priority support",
    extraCreditPrice: 8,
    features: ["Bulk unlock", "CSV + JSON backups", "Automation rules", "Priority support"],
  },
  {
    id: "business",
    name: "Business",
    price: 11999,
    currency: "INR",
    credits: 1900,
    validityDays: 365,
    seats: 25,
    exportAllowed: true,
    bulkUnlockAllowed: true,
    supportLevel: "Dedicated support",
    extraCreditPrice: 7,
    features: ["Bulk unlock", "Full exports", "Automation rules", "Dedicated support"],
  },
  {
    id: "enterprise",
    name: "Enterprise",
    price: 29999,
    currency: "INR",
    credits: 5200,
    validityDays: 365,
    seats: 100,
    exportAllowed: true,
    bulkUnlockAllowed: true,
    supportLevel: "Dedicated support",
    extraCreditPrice: 6,
    features: ["Bulk unlock", "Full exports", "Priority support", "Custom onboarding"],
  },
];

// Profit check for one plan and its extra credits. Uses the maximum allowed
// commission rates so a later rate change cannot turn a sale into a loss.
export function packageProfitability(
  pkg: Pick<PackageDef, "price" | "credits" | "extraCreditPrice">,
  creditToInrPaise = MAX_PARTNER_CREDIT_PAISE
): { revenuePerCreditPaise: number; extraCreditPaise: number; planMarginPaise: number; extraMarginPaise: number; profitable: boolean } {
  const partnerCreditPaise = Math.max(0, Math.min(MAX_PARTNER_CREDIT_PAISE, Math.round(creditToInrPaise)));
  const commissionOnPaise = (amount: number) => Math.floor((amount * MAX_COMMISSION_BPS) / 10000);
  const contributorPaise = commissionOnPaise(partnerCreditPaise);
  const price = Math.max(0, Number(pkg.price) || 0);
  const credits = Math.max(0, Math.round(Number(pkg.credits) || 0));
  const revenuePerCreditPaise = credits > 0 ? Math.floor((price * 100) / credits) : 0;
  const extraCreditPaise = Math.round(Math.max(0, Number(pkg.extraCreditPrice) || 0) * 100);
  const planMarginPaise = revenuePerCreditPaise - commissionOnPaise(revenuePerCreditPaise) - contributorPaise;
  const extraMarginPaise = extraCreditPaise - commissionOnPaise(extraCreditPaise) - contributorPaise;
  return {
    revenuePerCreditPaise,
    extraCreditPaise,
    planMarginPaise,
    extraMarginPaise,
    profitable: (credits === 0 || planMarginPaise > 0) && extraMarginPaise > 0,
  };
}

// Features that repeat the numeric credits/seats fields are removed so the UI
// can never show two different numbers for the same plan. Extra credit price is
// floored at the plan's own price per credit and at MIN_CREDIT_SALE_PRICE so
// every sale stays profitable.
const DUPLICATE_PLAN_FEATURE = /^\s*\d[\d,]*\s+(prospect\s+unlocks?|unlock\s+credits?|user\s+seats?|team\s+seats?)\s*$/i;

export function normalizePackages(packages: PackageDef[]): PackageDef[] {
  return (Array.isArray(packages) ? packages : []).map((p) => {
    const price = Math.max(0, Number(p.price) || 0);
    const credits = Math.max(0, Math.round(Number(p.credits) || 0));
    const floor = credits > 0 ? Math.max(1, Math.ceil(price / credits), MIN_CREDIT_SALE_PRICE) : Math.max(1, MIN_CREDIT_SALE_PRICE);
    const rawExtra = Number(p.extraCreditPrice);
    const extraCreditPrice = Number.isFinite(rawExtra) && rawExtra > 0 ? Math.max(rawExtra, floor) : floor;
    const features = Array.isArray(p.features) ? p.features.filter((f) => !DUPLICATE_PLAN_FEATURE.test(String(f))) : [];
    return { ...p, price, credits, extraCreditPrice, features };
  });
}

export const DEFAULT_CONFIG: PlatformConfig = {
  companyName: "V-Base",
  supportEmail: "",
  supportHours: "",
  unlockCost: 5,
  fieldPrices: { ...DEFAULT_FIELD_PRICES },
  freePlan: { ...DEFAULT_FREE_PLAN },
  enrichment: { ...DEFAULT_ENRICHMENT, fieldPrices: { ...DEFAULT_ENRICH_PRICES } },
  categoryCosts: {},
  starterCredits: DEFAULT_FREE_PLAN.monthlyCredits,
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
      body: `Last updated: 30 December 2026

1. About this policy
V-Base provides AI-assisted B2B prospect intelligence, sales automation, CRM, credit wallets, referral partner tools and a Chrome prospecting extension. This policy explains what personal data we collect, why we use it, how we protect it and the choices available to you. It applies to the V-Base website, web application, API and Chrome extension.

2. Data we collect
- Account data: name, email address, authentication identifiers, email verification status, organisation membership and role.
- Workspace and CRM data: company details, contacts, leads, opportunities, tasks, activities, notes, tags, custom fields, imports, exports and prospect unlock history that you or your team submit.
- Billing and credits data: plan, credit balance, credit ledger, payment references, invoices or receipts you provide, and verified payment records.
- Referral and partner data: referral codes, attribution, commission records, payout details and withdrawal requests.
- Usage and security data: API requests, feature usage, rate-limit events, audit logs, fraud-prevention signals such as referral relationships and refund patterns, and technical logs such as IP address, browser type and timestamps.
- Local extension data: captured prospect data, preferences and offline queue records stored in Chrome extension storage on your device.

3. How we use data
We use data to provide and secure the service, create workspaces, deliver prospect search and CRM features, process credits and payments, calculate referral commissions, prevent fraud and abuse, provide support, improve reliability, meet legal obligations and send service messages. We do not sell personal data.

4. Legal basis
Where applicable, we process data to perform our contract with you, with your consent, to comply with legal obligations, and for legitimate business interests such as security, fraud prevention and service improvement. For users in India, we aim to handle personal data in line with the Digital Personal Data Protection Act, 2023 and applicable rules. Where the GDPR or similar law applies, you may have additional rights described below.

5. Prospect and contact data
V-Base processes business contact information that customers or partners submit or that is made available through permitted sources. Customers and partners must have a lawful basis to submit data and must follow our Acceptable Use Policy. Protected contact fields are masked in the browser and released only after an authorised, successful credit unlock. We do not intentionally collect sensitive personal data such as financial account numbers, health data, biometric data, caste, religion, political views or data of children.

6. Sharing and processors
We use trusted service providers to host and operate V-Base, including Firebase Authentication, Google Cloud Firestore, Cloudflare Workers and Firebase Hosting. Email, support, payment, enrichment and verification providers may be used when configured. Providers process data on our instructions. We may disclose data if required by law, to protect rights and safety, or in connection with a merger or sale subject to appropriate safeguards. We do not share one workspace's private CRM data with another workspace or with referral partners except as needed for authorised referral and commission records.

7. Cookies and local storage
We use browser storage for sign-in sessions, theme, language and currency preferences, and extension state. We do not use advertising cookies. You can clear local storage in your browser, but this may sign you out or reset preferences.

8. Data retention
We keep account, workspace and financial records while your account is active and afterwards as needed for audit, tax, accounting, fraud prevention, dispute resolution and legal compliance. Credit, commission, payment, withdrawal and reversal records are retained to preserve financial integrity. You may request deletion of account or CRM data, subject to records we must keep by law or for legitimate financial and security purposes.

9. Security
We use server-side authentication and authorisation, organisation-level checks, encrypted connections, restricted secrets, audit logging, rate limiting and idempotency controls for financial actions. No internet service is completely secure. Protect your password, enable available account protections and report suspected misuse promptly.

10. International transfers
Our providers may process data in India or other countries. Where required, we use appropriate safeguards for cross-border transfers. By using V-Base you understand that data may be processed outside your country.

11. Your rights and choices
You may request access, correction, deletion, restriction, portability or withdrawal of consent, and you may object to certain processing. Workspace administrators can update much of their data directly. To make a request, contact us using the support email shown in the application. We may need to verify your identity and will respond within a reasonable period or as required by law. You may also have the right to complain to your data protection authority.

12. Children
V-Base is a business service and is not intended for children under 18. We do not knowingly collect personal data from children. Contact us if you believe a child has created an account.

13. Changes
We may update this policy as the service changes. We will post the new version with a revised date and, where appropriate, give additional notice.

14. Contact
For privacy questions or requests, contact us through the support email shown in the application or your workspace Support page. Please include enough detail for us to identify your account and request.`,
      updatedAt: "2026-12-30",
    },
    terms: {
      title: "Terms of Service",
      body: `Last updated: 30 December 2026

1. Agreement
By creating an account, accessing a workspace or using the V-Base website, API, CRM, referral tools or Chrome extension, you agree to these Terms of Service, our Privacy Policy and our Acceptable Use Policy. If you use V-Base for an organisation, you confirm that you are authorised to bind that organisation.

2. Accounts and eligibility
You must be at least 18 years old and use accurate information. You are responsible for your account, team members, credentials and activity in your workspace. Do not share passwords or let unauthorised persons access your workspace. Notify us promptly of suspected unauthorised access.

3. Workspace and roles
Each workspace is isolated. Owners and administrators control members, settings, billing requests and data. Roles may limit search, unlock, export, CRM and administrative actions. You are responsible for ensuring members follow these Terms.

4. Plans, credits and payments
V-Base uses prepaid credits and may offer free and paid plans. Package features, prices, currencies, credit validity and limits are shown in the application and may change for future purchases. Unless online payment is enabled and clearly stated at checkout, payments are arranged manually and credits are allocated only after an administrator verifies the payment reference. You are responsible for applicable taxes. Credits are non-transferable, have no cash value except as required by law, and may expire according to the applicable plan.

5. Prospect data and unlocks
V-Base provides business prospect information for lawful B2B research and sales. Some data is provided by third parties or partners, and we do not guarantee that every record is complete, current or error-free. Protected fields remain masked until an authorised user spends credits. Credits are charged for a successful unlock of selected fields and are not charged again for the same field in the same workspace. You must independently verify information before relying on it and must follow applicable privacy, marketing and anti-spam laws.

6. Referral partner programme
Partner commissions, tiers, eligibility periods, approval rules, holds, reversals and withdrawals are governed by the programme configuration in the application. Commission estimates, forecasts and projections are not guaranteed income. V-Base may hold or reverse commissions for refunds, chargebacks, failed payments, duplicate events, self-referral, fraud or abuse. A partner may not approve their own commission or withdrawal. Withdrawals are paid only after approval and, where required, confirmed payment.

7. AI and automated features
AI-style features may use rule-based logic or approved external providers when configured. Outputs are assistive only. You remain responsible for decisions, outreach, compliance and any content you send. We do not guarantee accuracy, availability or fitness for a particular purpose.

8. Customer data and licence
You keep ownership of data you submit to your workspace. You grant V-Base a limited licence to host, process, secure and display that data to provide the service and comply with law. You are responsible for having the rights and lawful basis to submit prospect, contact and CRM data.

9. Intellectual property
V-Base, its software, design, database structure, documentation and branding belong to V-Base or its licensors. You may not copy, resell, reverse engineer or create competing services from the platform except as permitted by law.

10. Third-party services
Third-party providers such as Firebase, Cloudflare and configured integrations have their own terms. We are not responsible for third-party services outside our control.

11. Suspension and termination
We may suspend or terminate access for breach of these Terms, non-payment, fraud, abuse, security risk or legal requirements. You may stop using the service and request closure of your workspace. Financial and audit records may be retained as described in our Privacy Policy and Data Handling policy.

12. Disclaimers
To the maximum extent permitted by law, V-Base is provided on an as-is and as-available basis. We disclaim implied warranties of merchantability, fitness for a particular purpose, accuracy and non-infringement. Nothing in these Terms limits rights that cannot be limited by law.

13. Limitation of liability
To the maximum extent permitted by law, V-Base is not liable for indirect, incidental, special, consequential or punitive damages, or for loss of profits, revenue, data or business opportunity. Our total liability for a claim relating to the service is limited to the amount you paid to V-Base for the service in the 12 months before the event giving rise to the claim, or the minimum amount required by law.

14. Indemnity
You agree to defend and indemnify V-Base against claims arising from your misuse of the service, unlawful data, unlawful outreach, breach of these Terms or violation of third-party rights, to the extent permitted by law.

15. Changes to the service or Terms
We may update features and these Terms. We will post the updated Terms with a new date. Continued use after an update means you accept the updated Terms. If you do not agree, stop using the service.

16. Governing law and disputes
These Terms are governed by the laws of India. Subject to applicable consumer protections, courts in India have exclusive jurisdiction. Please contact us first so we can try to resolve the issue informally.

17. Contact
Questions about these Terms may be sent through the support email shown in the application or your workspace Support page.`,
      updatedAt: "2026-12-30",
    },
    acceptableUse: {
      title: "Acceptable Use Policy",
      body: `Last updated: 30 December 2026

1. Purpose
This policy protects V-Base, our customers, referral partners and the people whose business data is processed through the service. It applies to all users, workspace members, API users, referral partners and Chrome extension users.

2. Prohibited activity
You must not:
- scrape, crawl, harvest or bulk-extract data from V-Base or the Chrome extension beyond permitted user-visible capture features and configured limits;
- resell, redistribute, publish or commercially exploit prospect data except as allowed by your plan and applicable law;
- upload or process data you obtained unlawfully, without consent or without a lawful basis;
- submit sensitive personal data, financial account numbers, government IDs, health data, biometric data, data of children or data unrelated to business purposes;
- use V-Base to send spam, unsolicited bulk messages, harassment, discriminatory content, malware or misleading communications;
- violate anti-spam, telemarketing, do-not-call, privacy, data protection, consumer protection or export laws, including the DPDP Act, 2023, the Information Technology Act, 2000 and TRAI rules where applicable;
- attempt to bypass authentication, roles, organisation isolation, credits, rate limits, paid fields or security controls;
- share accounts, create duplicate accounts to avoid limits, or use another person's credentials;
- commit referral fraud, self-referral, fake purchases, artificial conversions, collusive refunds, chargeback abuse or manipulation of attribution, cookies or referral links;
- interfere with the service, introduce malicious code, overload the API, probe vulnerabilities without written permission or use automated access that harms reliability;
- reverse engineer, copy or build a competing service from the platform, except where permitted by law.

3. Prospect data rules
Use prospect data only for legitimate B2B research, sales and CRM purposes. Confirm the identity and relevance of contacts before outreach. Honour opt-out and do-not-contact requests promptly. Do not infer or use sensitive characteristics. Masked data must not be combined with other sources to identify a person without a lawful basis.

4. Customer responsibilities
Workspace owners must manage member access, train users, keep credentials safe, review imports and exports, and ensure their organisation has the right to process submitted data. Referral partners must submit only lawful business leads and must not impersonate V-Base or customers.

5. Fair use and limits
Daily search, unlock, export, enrichment and API limits apply. Automated bulk capture is limited to permitted visible page content. Do not bypass pagination, access restrictions, rate limits or website terms. V-Base may set reasonable limits to protect the service.

6. Enforcement
We may investigate suspected violations, hold or reverse commissions, restrict features, suspend or terminate accounts, remove content and report unlawful activity to authorities. We may preserve relevant records for investigation and legal compliance. Serious or repeated violations may result in permanent removal.

7. Reporting
Report abuse, security issues or illegal content through the support email shown in the application or your workspace Support page. Include relevant record IDs and details so we can investigate.`,
      updatedAt: "2026-12-30",
    },
    refund: {
      title: "Refund Policy",
      body: `Last updated: 30 December 2026

1. Scope
This policy explains refunds and adjustments for V-Base credits, plans, enrichments and partner commissions. It does not limit rights you have under applicable consumer law.

2. Payments and credit allocation
Unless online payment is enabled and clearly shown at checkout, V-Base payments are handled manually. Credits are added only after an administrator verifies the payment reference. Contact support with your payment reference if a payment is not reflected in your wallet.

3. Duplicate or incorrect payments
If you are charged twice for the same purchase or pay an incorrect amount, contact us with the payment reference. After verification, we will correct the duplicate or excess payment by wallet credit or refund to the original payment method where possible. Related commissions may be adjusted or reversed.

4. Used credits and unlocked fields
Credits spent to reveal contact fields are generally non-refundable once the field is shown. If a technical failure shows a field that was not unlocked, report it so we can correct the access record. Unused promotional or free-plan credits have no cash value.

5. Enrichment and verification
For eligible enrichment jobs, V-Base reserves credits before processing and refunds reserved credits for failed or not-found fields according to the configured policy. Format checks are not a guarantee that an email or phone is active. Do not request enrichment for data you are not authorised to process.

6. Unused paid credits and plan changes
Unused paid credits may be refunded only where required by law or approved by V-Base in writing. Package validity, taxes and limits apply as shown at purchase. If a paid plan is cancelled, future charges stop unless the plan states otherwise. Credits already consumed and applicable taxes are not refunded.

7. Chargebacks, disputes and reversals
If a payment is reversed, charged back, disputed, cancelled or found to be fraudulent, V-Base may remove related credits, hold the account, reverse referral commissions and recover amounts already paid to partners through a receivable or negative adjustment according to admin policy. We do not create a negative withdrawable partner balance without a recorded adjustment. We may share necessary transaction records with payment providers and authorities to resolve disputes.

8. Partner withdrawals
Partner withdrawals are subject to approval, minimum and maximum limits, holding periods, risk checks, verification and payout method rules. A withdrawal is paid only after confirmed payment or authorised manual confirmation with a payment reference. Failed payouts may be retried or returned according to the provider result. Commissions that are reversed reduce eligible earnings.

9. How to request a refund
Submit your request through the support email shown in the application or your workspace Support page. Include your workspace name, payment reference, purchase date, amount and reason. We may ask for reasonable verification. We will confirm the decision and, if approved, process the refund within a reasonable period. Provider processing times may vary.

10. Non-refundable cases
Refunds may be refused for misuse, breach of the Acceptable Use Policy, fraud, already revealed contact fields, expired credits, taxes already paid, or where a refund would violate law or provider rules. Nothing here excludes rights that cannot be excluded by law.`,
      updatedAt: "2026-12-30",
    },
    dataHandling: {
      title: "Data Handling",
      body: `Last updated: 30 December 2026

1. Overview
This policy describes how V-Base stores, isolates, secures, retains and deletes data in the platform. It applies to the web application, API, Firebase services, Cloudflare Workers and Chrome extension.

2. Architecture and storage
- Firebase Authentication manages sign-in and identity tokens.
- Google Cloud Firestore stores account, organisation, workspace, CRM, credit ledger, referral and audit data.
- Cloudflare Workers run backend APIs and scheduled jobs. Secrets are stored as Worker secrets, not in frontend bundles.
- Firebase Hosting serves the web application.
- The Chrome extension stores only necessary local data, preferences and offline queue records in extension storage.

3. Organisation isolation
Each workspace has its own organisation ID. Backend routes check authentication, membership, role and organisation ownership on every protected request. Direct browser access to Firestore is denied by security rules. Platform administrators need a recorded support-access grant to view a customer workspace. Referral partners see only their own permitted partner and referral records.

4. Data categories
- Account and identity data
- Workspace and CRM content
- Credit, payment, commission and withdrawal ledgers
- Referral attribution and fraud-prevention records
- Audit, security and technical logs
- Configuration and legal records
- Extension local queue data

5. Access and permissions
Access is role-based: Super Admin, Organisation Admin, Team Member and Referral Partner. Financial and platform-wide data is restricted. Sensitive admin actions require permission checks, reason capture and audit logging where implemented. Passwords are never stored by V-Base; authentication uses Firebase managed authentication.

6. Security measures
We use encrypted HTTPS/TLS connections, provider-managed encryption at rest, server-side validation, organisation checks, rate limiting, idempotency controls for financial operations, webhook signature verification and restricted secret storage. No method is completely secure, but we review and improve controls as the service grows.

7. Retention
We keep data while the account or workspace is active and afterwards as needed for legal, tax, accounting, audit, fraud prevention, dispute and security purposes. Credit, payment, commission, withdrawal, reversal and audit records may be kept for the period required by law and legitimate financial integrity needs. Archived records may remain in backups until their retention period ends.

8. Deletion and closure
Workspace owners and authorised administrators can delete CRM records and request workspace closure. Some records cannot be immediately deleted if we must retain them for financial, tax, fraud or legal reasons. When deletion is permitted, we remove or anonymise data within a reasonable period, subject to backup retention. We do not delete financial ledgers silently.

9. Backups and recovery
Application-level CSV and JSON exports let authorised workspace administrators download their own data. Provider-level Firestore backups or point-in-time recovery are used only when configured and verified. We do not claim automated backups are active unless they are configured and tested. Restoration is performed by authorised administrators using the configured provider tools.

10. International processing
Firebase, Google Cloud and Cloudflare may process data in multiple countries. We use providers with appropriate security controls and, where required, contractual safeguards for cross-border transfers.

11. Incident response
If we become aware of a security incident affecting personal data, we investigate, contain the issue, restore service, and notify affected customers and authorities where required by applicable law. We keep incident records and improve controls based on lessons learned.

12. Customer responsibilities
Customers must keep credentials secure, manage member access, avoid uploading unnecessary or sensitive personal data, follow the Acceptable Use Policy and maintain their own lawful basis for prospect and contact data. Do not store passwords, payment card numbers or government identifiers in CRM fields.

13. Contact
For data handling, access, deletion or security questions, contact us through the support email shown in the application or your workspace Support page.`,
      updatedAt: "2026-12-30",
    },
  },
  paymentMode: "manual",
  legalEntity: { ...DEFAULT_LEGAL_ENTITY },
  supportNote: "",
  referral: DEFAULT_REFERRAL_CONFIG,
  festivalTheme: { ...DEFAULT_FESTIVAL_THEME },
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function mergeLegal(input: Record<string, LegalDoc> | undefined): Record<string, LegalDoc> {
  const out: Record<string, LegalDoc> = { ...DEFAULT_CONFIG.legal, ...(input || {}) };
  for (const key of Object.keys(DEFAULT_CONFIG.legal)) {
    const saved = input?.[key];
    const body = String(saved?.body || "").trim();
    // Upgrade old placeholder templates without overwriting admin-authored policies.
    if (!saved || !body || body.includes("Template text.")) {
      out[key] = DEFAULT_CONFIG.legal[key];
    }
  }
  return out;
}

export async function getConfig(env: Env): Promise<PlatformConfig> {
  const doc = await getDoc(env, "settings/platform");
  if (!doc) return DEFAULT_CONFIG;
  const data = doc.data as Partial<PlatformConfig>;
  const freePlan = mergeFreePlan(data.freePlan);
  return {
    ...DEFAULT_CONFIG,
    ...data,
    packages: normalizePackages(Array.isArray(data.packages) && data.packages.length > 0 ? data.packages : DEFAULT_CONFIG.packages),
    freePlan,
    // Free plan monthly credits are the single source of truth for free workspaces.
    starterCredits: freePlan.enabled !== false ? freePlan.monthlyCredits : Math.max(0, Math.round(Number(data.starterCredits ?? DEFAULT_CONFIG.starterCredits) || 0)),
    modules: { ...DEFAULT_CONFIG.modules, ...(data.modules || {}) },
    legal: mergeLegal(data.legal as Record<string, LegalDoc> | undefined),
    legalEntity: {
      ...DEFAULT_LEGAL_ENTITY,
      ...(data.legalEntity && typeof data.legalEntity === "object" ? data.legalEntity : {}),
    },
    maintenance: { ...DEFAULT_CONFIG.maintenance, ...(data.maintenance || {}) },
    categoryCosts: data.categoryCosts || {},
    fieldPrices: mergeFieldPrices(data.fieldPrices),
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
    legalEntity: config.legalEntity,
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
