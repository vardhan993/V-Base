/**
 * Explainable lead scoring, ported from `backend/src/nexus/core/lead_scoring.py`.
 *
 * Two numbers, never one opaque score:
 *  - fit: firmographic and completeness signals (business email, decision role,
 *    company size, industry, geography, contactability).
 *  - engagement: driven only by real activity rows. No activity means zero.
 *
 * Every rule reports its points and a human-readable reason, so the UI can
 * explain any number. Keep this file in step with the Python module: the REST
 * API and Convex must score the same lead the same way.
 */

export const FREE_EMAIL_DOMAINS = new Set([
  "aol.com",
  "gmail.com",
  "gmx.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mail.com",
  "outlook.com",
  "protonmail.com",
  "rediffmail.com",
  "yahoo.com",
  "ymail.com",
]);

export const DECISION_MAKER_TOKENS = [
  "chief",
  "founder",
  "co-founder",
  "owner",
  "president",
  "partner",
  "principal",
  "managing director",
  "general manager",
  "head of",
  "director",
  "vice president",
  "vp",
  "ceo",
  "cto",
  "cfo",
  "coo",
  "cmo",
  "cio",
  "cro",
  "cpo",
  "svp",
  "evp",
];

export const DEFAULT_TARGET_INDUSTRIES = [
  "Software",
  "SaaS",
  "Data Analytics",
  "AI/ML",
  "FinTech",
  "Health Tech",
  "Information Technology",
  "Enterprise",
];

export const DEFAULT_TARGET_COUNTRIES = [
  "India",
  "United States",
  "United Kingdom",
  "Canada",
  "Germany",
];

export const DEFAULT_SIZE_BAND: [number, number] = [11, 200];

export const FIT_WEIGHT = 0.7;

export const DEFAULT_WEIGHTS: Record<string, number> = {
  business_email: 15,
  email_present: 10,
  phone_present: 10,
  linkedin_present: 8,
  decision_maker: 15,
  seniority_known: 5,
  company_known: 10,
  company_size_target: 10,
  industry_fit: 8,
  geography_fit: 9,
  next_step_scheduled: 5,
  consent_known: 5,
  logged_interaction: 12,
  recent_interaction: 8,
};

const ENGAGEMENT_KEYS = ["logged_interaction", "recent_interaction"] as const;

export type RuleKind = "fit" | "engagement";

export interface ScoreRule {
  key: string;
  label: string;
  kind: RuleKind;
  weight: number;
  points: number;
  earned: boolean;
  detail: string;
}

export interface ScoreInput {
  email?: string;
  phone?: string;
  linkedinUrl?: string;
  jobTitle?: string;
  seniority?: string;
  companyName?: string;
  companyId?: string;
  employeeCount?: number;
  industry?: string;
  country?: string;
  nextFollowUpAt?: number;
  consentStatus?: string;
}

export interface ScoreResult {
  fitScore: number;
  engagementScore: number;
  totalScore: number;
  rules: ScoreRule[];
  summary: string;
}

export interface ScoringConfig {
  weights?: Record<string, number>;
  targetIndustries?: string[];
  targetCountries?: string[];
  sizeBand?: [number, number];
}

function hasText(value: unknown): boolean {
  return Boolean(value) && String(value).trim() !== "";
}

export function emailDomain(email?: string): string | undefined {
  if (!email || !email.includes("@")) return undefined;
  return email.split("@").pop()?.trim().toLowerCase() || undefined;
}

export function isFreeEmail(email?: string): boolean {
  const domain = emailDomain(email);
  return Boolean(domain) && FREE_EMAIL_DOMAINS.has(domain as string);
}

export function isDecisionMaker(jobTitle?: string, seniority?: string): boolean {
  const haystack = [jobTitle, seniority].filter(Boolean).join(" ").toLowerCase();
  if (!haystack) return false;
  return DECISION_MAKER_TOKENS.some((token) => haystack.includes(token));
}

function clamp(value: number, low = 0, high = 100): number {
  return Math.max(low, Math.min(high, Math.round(value)));
}

export interface ActivityStats {
  activityCount: number;
  recentActivityCount: number;
  lastActivityAt?: number;
}

/**
 * Score a lead. `activity` must come from real activity rows; passing zeroes is
 * accurate ("nothing logged"), not a penalty.
 */
export function scoreLead(
  input: ScoreInput,
  activity: ActivityStats = { activityCount: 0, recentActivityCount: 0 },
  config: ScoringConfig = {},
  now: number = Date.now()
): ScoreResult {
  const weights = config.weights ?? {};
  const targetIndustries = config.targetIndustries ?? DEFAULT_TARGET_INDUSTRIES;
  const targetCountries = config.targetCountries ?? DEFAULT_TARGET_COUNTRIES;
  const [low, high] = config.sizeBand ?? DEFAULT_SIZE_BAND;
  const rules: ScoreRule[] = [];

  const add = (
    key: string,
    label: string,
    kind: RuleKind,
    earned: boolean,
    detail: string
  ) => {
    const weight = weights[key] ?? DEFAULT_WEIGHTS[key] ?? 0;
    rules.push({
      key,
      label,
      kind,
      weight,
      points: earned ? weight : 0,
      earned,
      detail,
    });
  };

  const hasEmail = hasText(input.email);
  const free = isFreeEmail(input.email);

  add("email_present", "Email address on file", "fit", hasEmail,
    hasEmail ? "Email present" : "No email address yet");
  add("business_email", "Business (non-free) email domain", "fit", hasEmail && !free,
    hasEmail && !free ? String(input.email) : free ? "Free provider domain" : "No business email");
  add("phone_present", "Phone number on file", "fit", hasText(input.phone),
    hasText(input.phone) ? "Phone present" : "No phone number yet");
  add("linkedin_present", "LinkedIn profile on file", "fit", hasText(input.linkedinUrl),
    hasText(input.linkedinUrl) ? "Profile linked" : "No LinkedIn profile");

  const decision = isDecisionMaker(input.jobTitle, input.seniority);
  add("decision_maker", "Decision-making role", "fit", decision,
    decision ? String(input.jobTitle || input.seniority) : "Role does not read as a decision maker");
  add("seniority_known", "Seniority recorded", "fit", hasText(input.seniority),
    hasText(input.seniority) ? `Seniority: ${input.seniority}` : "Seniority not recorded");

  const companyKnown = hasText(input.companyName) || Boolean(input.companyId);
  add("company_known", "Company identified", "fit", companyKnown,
    input.companyName || "Company not identified");

  const employees = input.employeeCount;
  const inBand = typeof employees === "number" && employees >= low && employees <= high;
  add("company_size_target", `Headcount in target band (${low}-${high})`, "fit", inBand,
    typeof employees === "number" ? `${employees} employees` : "Headcount unknown");

  const industry = input.industry;
  const industryMatch =
    hasText(industry) &&
    targetIndustries.some((target) => String(industry).toLowerCase().includes(target.toLowerCase()));
  add("industry_fit", "Industry in target list", "fit", industryMatch,
    hasText(industry) ? String(industry) : "Industry unknown");

  const country = input.country;
  const countryMatch =
    hasText(country) &&
    targetCountries.some((target) => target.toLowerCase() === String(country).trim().toLowerCase());
  add("geography_fit", "Geography in target list", "fit", countryMatch,
    hasText(country) ? String(country) : "Country unknown");

  const scheduled = input.nextFollowUpAt !== undefined && input.nextFollowUpAt !== null;
  add("next_step_scheduled", "Next follow-up scheduled", "fit", scheduled,
    scheduled ? "Follow-up scheduled" : "No follow-up scheduled");
  add("consent_known", "Communication preference recorded", "fit", hasText(input.consentStatus),
    String(input.consentStatus || "Consent not recorded"));

  // Engagement: real activity only.
  add("logged_interaction", "At least one interaction logged", "engagement",
    activity.activityCount > 0,
    activity.activityCount ? `${activity.activityCount} logged interaction(s)` : "No interactions logged");
  add("recent_interaction", "Interaction in the last 30 days", "engagement",
    activity.recentActivityCount > 0,
    activity.recentActivityCount ? `${activity.recentActivityCount} recent interaction(s)` : "No recent interaction");

  const fitScore = clamp(rules.filter((r) => r.kind === "fit").reduce((sum, r) => sum + r.points, 0));
  const engagementMax = ENGAGEMENT_KEYS.reduce(
    (sum, key) => sum + (weights[key] ?? DEFAULT_WEIGHTS[key] ?? 0),
    0
  );
  const engagementEarned = rules
    .filter((r) => r.kind === "engagement")
    .reduce((sum, r) => sum + r.points, 0);
  let engagementScore = engagementMax ? clamp((100 * engagementEarned) / engagementMax) : 0;

  // Decay: old interactions must not keep a lead hot forever.
  if (activity.activityCount > 0 && activity.lastActivityAt !== undefined) {
    const days = Math.floor((now - activity.lastActivityAt) / 86_400_000);
    if (days > 30) {
      const decay = Math.max(0.25, 1 - (days - 30) / 90);
      engagementScore = clamp(engagementScore * decay);
    }
  }

  const totalScore = clamp(fitScore * FIT_WEIGHT + engagementScore * (1 - FIT_WEIGHT));
  const earned = rules.filter((r) => r.earned).map((r) => r.label);
  const summary = earned.length ? `Met: ${earned.join(", ")}` : "No scoring rules met yet.";

  return { fitScore, engagementScore, totalScore, rules, summary };
}

/** Fit and engagement from a stored breakdown (keeps old rows consistent). */
export function splitScores(rules: ScoreRule[]): { fit: number; engagement: number } {
  const fit = rules.filter((r) => r.kind === "fit").reduce((s, r) => s + r.points, 0);
  const earned = rules.filter((r) => r.kind === "engagement").reduce((s, r) => s + r.points, 0);
  const weight = rules.filter((r) => r.kind === "engagement").reduce((s, r) => s + r.weight, 0);
  return {
    fit: clamp(fit),
    engagement: weight ? clamp((100 * earned) / weight) : 0,
  };
}
