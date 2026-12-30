import { describe, expect, it } from "vitest";
import { buildProspectDocs, availableFieldsOf, contactFromPrivate, unlockedFieldsOf } from "../src/lib/prospects";
import { DEFAULT_CONFIG, DEFAULT_PACKAGES, MAX_PARTNER_CREDIT_PAISE, fieldPriceFor, mergeFieldPrices, mergeFreePlan, mergeReferralConfig, nextMonthlyResetIso, normalizePackages, packageProfitability, publicConfig } from "../src/lib/config";

const built = buildProspectDocs({
  fullName: "Kunal Sharma",
  email: "kunal@acme.com",
  phone: "+91 98765 12345",
  linkedinUrl: "https://linkedin.com/in/kunal-sharma",
  title: "CTO",
  company: "Acme",
});

describe("field-by-field contact projection", () => {
  it("reveals only the unlocked fields", () => {
    const emailOnly = contactFromPrivate(built.privateDoc, ["email"]);
    expect(emailOnly.email).toBe("kunal@acme.com");
    expect(emailOnly.fullName).toBe("");
    expect(emailOnly.phone).toBe("");
    expect(emailOnly.linkedinUrl).toBe("");
    // Public business fields stay available.
    expect(emailOnly.company).toBe("Acme");
  });

  it("treats legacy unlock documents as fully unlocked", () => {
    expect(unlockedFieldsOf({ prospectId: "p1", credits: 5 })).toEqual(["fullName", "email", "phone", "linkedin"]);
  });

  it("reads the fields map of field-level unlocks", () => {
    expect(unlockedFieldsOf({ fields: { fullName: true, email: true, phone: false, linkedin: false } })).toEqual(["fullName", "email"]);
  });

  it("detects available fields from the public document", () => {
    expect(availableFieldsOf(built.publicDoc)).toEqual(["fullName", "email", "phone", "linkedin"]);
    expect(availableFieldsOf({ maskedName: "K**** S*****", hasEmail: true, hasPhone: false, hasLinkedIn: false })).toEqual(["fullName", "email"]);
  });
});

describe("configurable field prices and free plan", () => {
  it("uses the default field prices", () => {
    expect(fieldPriceFor(DEFAULT_CONFIG, "fullName")).toBe(1);
    expect(fieldPriceFor(DEFAULT_CONFIG, "email")).toBe(2);
    expect(fieldPriceFor(DEFAULT_CONFIG, "phone")).toBe(3);
    expect(fieldPriceFor(DEFAULT_CONFIG, "linkedin")).toBe(1);
  });

  it("clamps and merges field price overrides", () => {
    const prices = mergeFieldPrices({ email: 7, phone: -5, linkedin: 999999 });
    expect(prices.email).toBe(7);
    expect(prices.phone).toBe(0);
    expect(prices.linkedin).toBe(10000);
    expect(prices.fullName).toBe(1);
  });

  it("exposes field prices and free plan in the public config", () => {
    const pub = publicConfig({ ...DEFAULT_CONFIG, fieldPrices: { fullName: 1, email: 4, phone: 6, linkedin: 2 } });
    expect(pub.fieldPrices.email).toBe(4);
    expect(pub.freePlan.enabled).toBe(true);
    expect(pub.freePlan.monthlyCredits).toBe(DEFAULT_CONFIG.freePlan.monthlyCredits);
  });

  it("merges free plan overrides safely", () => {
    const plan = mergeFreePlan({ monthlyCredits: 30, seats: 0, savedLeads: 100 });
    expect(plan.monthlyCredits).toBe(30);
    expect(plan.seats).toBe(1);
    expect(plan.enabled).toBe(true);
  });

  it("computes the next monthly reset", () => {
    expect(nextMonthlyResetIso(new Date("2026-12-29T10:00:00Z"))).toBe("2027-01-01T00:00:00.000Z");
  });
});

describe("profit guard after partner commissions", () => {
  it("clamps the partner credit value below the sale price of a credit", () => {
    const config = mergeReferralConfig({ creditToInrPaise: 10_000 });
    expect(config.creditToInrPaise).toBe(MAX_PARTNER_CREDIT_PAISE);
  });

  it("keeps every default plan and extra credit profitable at maximum commission rates", () => {
    for (const pkg of DEFAULT_PACKAGES) {
      const result = packageProfitability(pkg);
      expect(result.profitable, pkg.name).toBe(true);
      expect(result.planMarginPaise, pkg.name).toBeGreaterThan(0);
      expect(result.extraMarginPaise, pkg.name).toBeGreaterThan(0);
    }
  });

  it("rejects plans and extra credits priced at or below the partner credit value", () => {
    expect(packageProfitability({ price: 599, credits: 120, extraCreditPrice: 6 }).profitable).toBe(false);
    expect(packageProfitability({ price: 600, credits: 120, extraCreditPrice: 6 }).profitable).toBe(false);
    expect(packageProfitability({ price: 1200, credits: 100, extraCreditPrice: 5 }).profitable).toBe(false);
    expect(packageProfitability({ price: 620, credits: 120, extraCreditPrice: 6 }).profitable).toBe(true);
    expect(packageProfitability({ price: 620, credits: 120, extraCreditPrice: 6 }).planMarginPaise).toBeGreaterThan(0);
  });

  it("floors the extra credit price so top-ups stay profitable", () => {
    const pkg = normalizePackages([{ ...DEFAULT_PACKAGES[0], price: 0, credits: 0, extraCreditPrice: 2 }])[0];
    expect(pkg.extraCreditPrice).toBe(5.01);
    expect(packageProfitability(pkg).profitable).toBe(true);
  });
});
