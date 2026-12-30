import type { Context } from "hono";
import type { Env } from "../env";

export type Role = "owner" | "admin" | "manager" | "sales" | "viewer";

export type Permission =
  | "org.manage"
  | "team.manage"
  | "settings.manage"
  | "credits.view"
  | "credits.request"
  | "audit.view"
  | "prospect.search"
  | "prospect.unlock"
  | "prospect.bulk"
  | "prospect.export"
  | "contact.view"
  | "crm.read"
  | "crm.write"
  | "org.delete";

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  owner: [
    "org.manage",
    "org.delete",
    "team.manage",
    "settings.manage",
    "credits.view",
    "credits.request",
    "audit.view",
    "prospect.search",
    "prospect.unlock",
    "prospect.bulk",
    "prospect.export",
    "contact.view",
    "crm.read",
    "crm.write",
  ],
  admin: [
    "org.manage",
    "team.manage",
    "settings.manage",
    "credits.view",
    "credits.request",
    "audit.view",
    "prospect.search",
    "prospect.unlock",
    "prospect.bulk",
    "prospect.export",
    "contact.view",
    "crm.read",
    "crm.write",
  ],
  manager: [
    "credits.view",
    "audit.view",
    "prospect.search",
    "prospect.unlock",
    "prospect.bulk",
    "prospect.export",
    "contact.view",
    "crm.read",
    "crm.write",
  ],
  sales: [
    "prospect.search",
    "prospect.unlock",
    "contact.view",
    "crm.read",
    "crm.write",
  ],
  viewer: ["prospect.search", "crm.read"],
};

export function can(role: Role | string | null | undefined, perm: Permission): boolean {
  if (!role) return false;
  const list = ROLE_PERMISSIONS[role as Role];
  return Array.isArray(list) && list.includes(perm);
}

export interface UserDoc {
  uid?: string;
  email: string;
  name: string;
  orgId: string | null;
  partnerId?: string | null;
  referredByPartnerId?: string | null;
  status: "active" | "disabled";
  onboarding?: {
    companyName?: string;
    industry?: string;
    businessType?: string;
    intendedUsage?: string;
    teamSize?: string;
  };
  onboardingComplete?: boolean;
  freeAllowanceUsedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface MemberDoc {
  uid: string;
  email: string;
  name: string;
  role: Role;
  status: "active" | "suspended";
  joinedAt: string;
  invitedBy?: string;
}

export interface OrgDoc {
  name: string;
  ownerId: string;
  status: "active" | "suspended";
  planId: string;
  industry?: string;
  businessType?: string;
  teamSize?: string;
  creditBalance: number;
  seatLimit: number;
  exportAllowed: boolean;
  bulkUnlockAllowed: boolean;
  supportLevel?: string;
  freePlan?: boolean;
  freePlanEligible?: boolean;
  freePlanPeriod?: string;
  freePlanGrantedAt?: string;
  planActivatedAt?: string;
  planValidUntil?: string;
  settings: Record<string, unknown>;
  usage: { day: string; searches: number; unlocks: number; exports: number };
  createdAt: string;
  updatedAt: string;
}

export interface PartnerWalletDoc {
  pendingUnits: number;
  approvedUnits: number;
  reservedUnits: number;
  lifetimeUnits: number;
  paidUnits: number;
  reversedUnits: number;
  paidPaise: number;
  frozen: boolean;
  frozenReason?: string;
  frozenAt?: string;
  frozenBy?: string;
  updatedAt: string;
}

export interface WalletDoc {
  balance: number;
  purchased: number;
  consumed: number;
  promotional: number;
  granted: number;
  updatedAt: string;
}

export interface Caller {
  uid: string;
  email: string;
  emailVerified: boolean;
  user: UserDoc;
  orgId: string | null;
  org: (OrgDoc & { id: string }) | null;
  member: MemberDoc | null;
  role: Role | null;
  isPlatformAdmin: boolean;
  isPlatformOwner: boolean;
  platformRole: "owner" | "admin" | null;
  unlimitedCredits: boolean;
  supportAccess: boolean;
  apiKeyId?: string;
  apiKeyScopes?: string[];
}

export type AppEnv = { Bindings: Env; Variables: { caller: Caller } };
export type AppContext = Context<AppEnv>;
