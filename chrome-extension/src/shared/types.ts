export type Role = "owner" | "admin" | "manager" | "sales" | "viewer";
export interface Wallet { balance: number; purchased: number; consumed: number; promotional: number; granted: number; updatedAt?: string; }
export interface OrgSummary {
  id: string; name: string; status: string; planId: string; ownerId: string; industry: string; businessType: string; teamSize: string;
  creditBalance: number; seatLimit: number; exportAllowed: boolean; bulkUnlockAllowed: boolean; supportLevel: string;
  settings: Record<string, unknown>; usage: { day: string; searches: number; unlocks: number; exports: number }; createdAt: string;
}
export interface MeResponse {
  user: { uid: string; email: string; name: string; emailVerified: boolean; status: string; onboardingComplete: boolean; onboarding: any; createdAt: string; };
  org: OrgSummary | null;
  member: { role: Role; status: string; joinedAt: string; supportAccess?: boolean } | null;
  role: Role | null;
  isPlatformAdmin: boolean;
  isPlatformOwner: boolean;
  platformRole: "owner" | "admin" | null;
  unlimitedCredits: boolean;
  wallet: Wallet | null;
  pendingInvites: any[];
  partner: any;
  platform: { unlockCost: number; fieldPrices: any; freePlan: any; starterCredits: number; modules: Record<string, boolean>; maintenance: any; announcements: any[]; supportEmail: string; bulkUnlockMax: number; };
}
export interface Prospect {
  id: string; maskedName: string; emailMasked: string; phoneMasked: string; linkedinMasked: string;
  hasEmail: boolean; hasPhone: boolean; hasLinkedIn: boolean; title: string; company: string; domain: string;
  industry: string; companySize: string; city: string; state: string; country: string; seniority: string;
  department: string; tags: string[]; source: string; verificationStatus: string; completeness: number; category: string;
  unlockCost: number; active: boolean;
}
export interface ContactDetails { fullName: string; email: string; phone: string; linkedinUrl: string; title: string; company: string; domain: string; industry: string; companySize: string; city: string; state: string; country: string; source: string; verificationStatus: string; }
export interface CapturedProspect { fullName?: string; title?: string; company?: string; website?: string; email?: string; phone?: string; linkedinUrl?: string; companyLinkedinUrl?: string; location?: string; industry?: string; description?: string; sourceUrl: string; capturedAt: string; }