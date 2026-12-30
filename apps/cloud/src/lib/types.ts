export type Role = "owner" | "admin" | "manager" | "sales" | "viewer";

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
}

export interface PartnerSummary {
  id: string;
  partnerCode: string;
  status: string;
  tier: string;
  name: string;
}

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

export interface LegalDoc {
  title: string;
  body: string;
  updatedAt?: string;
}

export interface LegalEntityConfig {
  entityName: string;
  entityType: string;
  registrationNumber: string;
  address: string;
  contactEmail: string;
  jurisdiction: string;
}

export type ContactField = "fullName" | "email" | "phone" | "linkedin";
export type FieldPrices = Record<ContactField, number>;

export interface FreePlanConfig {
  enabled: boolean;
  monthlyCredits: number;
  seats: number;
  savedLeads: number;
  searchLimitPerDay: number;
  unlockLimitPerDay: number;
  maxWorkspaces?: number;
}

export type EnrichField = "email" | "phone" | "linkedin" | "website" | "company" | "jobTitle" | "location" | "industry" | "companySize";
export type EnrichFieldPrices = Record<EnrichField, number>;
export type EnrichVerificationPolicy = "format_valid" | "verified_only";
export interface EnrichmentConfig {
  fieldPrices: EnrichFieldPrices;
  verificationPolicy: EnrichVerificationPolicy;
}

export interface FestivalThemeConfig {
  themeId: string;
  bannerText: string;
}

export interface PublicConfig {
  companyName: string;
  supportEmail: string;
  supportHours: string;
  supportNote: string;
  unlockCost: number;
  fieldPrices?: FieldPrices;
  freePlan?: FreePlanConfig;
  enrichment?: EnrichmentConfig;
  starterCredits: number;
  packages: PackageDef[];
  modules: Record<string, boolean>;
  announcements: Array<{ id: string; title: string; body: string; level: string; active: boolean; createdAt?: string }>;
  maintenance: { enabled: boolean; message: string };
  legal: Record<string, LegalDoc>;
  legalEntity?: LegalEntityConfig;
  paymentMode: string;
  referral?: ReferralConfig;
  festivalTheme?: FestivalThemeConfig;
}

export interface Wallet {
  balance: number;
  purchased: number;
  consumed: number;
  promotional: number;
  granted: number;
  updatedAt?: string;
}

export interface OrgSummary {
  id: string;
  name: string;
  status: string;
  planId: string;
  ownerId: string;
  industry: string;
  businessType: string;
  teamSize: string;
  creditBalance: number;
  seatLimit: number;
  exportAllowed: boolean;
  bulkUnlockAllowed: boolean;
  supportLevel: string;
  settings: Record<string, unknown>;
  usage: { day: string; searches: number; unlocks: number; exports: number };
  createdAt: string;
}

export interface MeResponse {
  user: {
    uid: string;
    email: string;
    name: string;
    emailVerified: boolean;
    status: string;
    onboardingComplete: boolean;
    onboarding: { companyName?: string; industry?: string; businessType?: string; intendedUsage?: string; teamSize?: string } | null;
    createdAt: string;
  };
  org: OrgSummary | null;
  member: { role: Role; status: string; joinedAt: string; supportAccess?: boolean } | null;
  role: Role | null;
  isPlatformAdmin: boolean;
  isPlatformOwner: boolean;
  platformRole: "owner" | "admin" | null;
  unlimitedCredits: boolean;
  wallet: Wallet | null;
  pendingInvites: Array<{ orgName?: string; inviteId?: string; role?: string }>;
  partner: PartnerSummary | null;
  platform: {
    unlockCost: number;
    fieldPrices: FieldPrices;
    freePlan: FreePlanConfig;
    starterCredits: number;
    modules: Record<string, boolean>;
    maintenance: { enabled: boolean; message: string };
    announcements: Array<{ id: string; title: string; body: string; level: string; active: boolean }>;
    supportEmail: string;
    bulkUnlockMax: number;
    festivalTheme?: FestivalThemeConfig;
  };
}

export interface Prospect {
  id: string;
  maskedName: string;
  emailMasked: string;
  phoneMasked: string;
  linkedinMasked: string;
  hasEmail: boolean;
  hasPhone: boolean;
  hasLinkedIn: boolean;
  title: string;
  company: string;
  domain: string;
  industry: string;
  companySize: string;
  city: string;
  state: string;
  country: string;
  seniority: string;
  department: string;
  tags: string[];
  source: string;
  verificationStatus: string;
  completeness: number;
  category: string;
  unlockCost: number;
  active: boolean;
}

export interface ContactDetails {
  fullName: string;
  email: string;
  phone: string;
  linkedinUrl: string;
  title: string;
  company: string;
  domain: string;
  industry: string;
  companySize: string;
  city: string;
  state: string;
  country: string;
  source: string;
  verificationStatus: string;
}

export interface UnlockedEntry {
  prospectId: string;
  unlock: { unlockedAt: string; credits: number; userId: string; userEmail: string; ledgerId: string; fields?: ContactField[] };
  unlockedFields?: ContactField[];
  prospect: Prospect;
  contact: ContactDetails | null;
}

export interface LedgerEntry {
  id?: string;
  orgId: string;
  userId: string;
  prospectId: string;
  credits: number;
  previousBalance: number;
  newBalance: number;
  type: string;
  reference: string;
  reason: string;
  paymentReference?: string;
  reverses?: string;
  createdAt: string;
}

export type CrmCollection =
  | "contacts"
  | "companies"
  | "leads"
  | "opportunities"
  | "tasks"
  | "activities"
  | "products"
  | "quotes"
  | "campaigns"
  | "sequences";

export interface CrmRecord {
  id: string;
  [key: string]: unknown;
}

export interface Member {
  uid: string;
  email: string;
  name: string;
  role: Role;
  status: string;
  joinedAt: string;
}

export interface Ticket {
  id: string;
  orgId?: string;
  orgName?: string;
  subject: string;
  category: string;
  priority: string;
  status: string;
  resolution?: string;
  createdAt: string;
  updatedAt: string;
  createdByEmail?: string;
  lastReplyBy?: string;
}

export interface TicketMessage {
  id: string;
  authorType: "customer" | "admin";
  authorName: string;
  body: string;
  createdAt: string;
}

export interface Organization extends OrgSummary {
  ownerEmail?: string;
  planValidUntil?: string;
}
