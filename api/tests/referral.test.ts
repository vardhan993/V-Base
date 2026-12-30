import { describe, expect, it } from "vitest";
import { DEFAULT_REFERRAL_CONFIG, mergeReferralConfig, type PlatformConfig } from "../src/lib/config";
import {
  availablePaise,
  availableUnits,
  buildDedupeKeys,
  calcCommissionForPartner,
  calcCommissionUnits,
  defaultWallet,
  effectiveRateBps,
  extractDomain,
  formatPaise,
  formatUnits,
  maskAccountNumber,
  maskUpi,
  normalizeCompany,
  normalizeEmail,
  normalizeLinkedIn,
  normalizePhone,
  payoutSummary,
  reservationUnits,
  tierEligibility,
  unitsToPaise,
} from "../src/lib/referral";

describe("integer commission calculation", () => {
  it("calculates 20% of 2 credits as 40 smallest units (0.4 credits)", () => {
    const result = calcCommissionUnits({ credits: 2, rateBps: 2000, allowFractionalCredits: true });
    expect(result.totalUnits).toBe(200);
    expect(result.commissionUnits).toBe(40);
    expect(result.platformRetainedUnits).toBe(160);
  });

  it("handles 5 credits at 20% as 100 units (1 credit) and 400 retained", () => {
    const result = calcCommissionUnits({ credits: 5, rateBps: 2000, allowFractionalCredits: true });
    expect(result.commissionUnits).toBe(100);
    expect(result.platformRetainedUnits).toBe(400);
  });

  it("rounds down to whole credits when fractional credits are disabled", () => {
    const result = calcCommissionUnits({ credits: 2, rateBps: 2000, allowFractionalCredits: false });
    expect(result.commissionUnits).toBe(0);
    expect(result.platformRetainedUnits).toBe(200);
    const larger = calcCommissionUnits({ credits: 7, rateBps: 2000, allowFractionalCredits: false });
    expect(larger.commissionUnits).toBe(100);
    expect(larger.platformRetainedUnits).toBe(600);
  });

  it("applies minimum and maximum caps without exceeding credits paid", () => {
    const min = calcCommissionUnits({ credits: 2, rateBps: 2000, allowFractionalCredits: true, minUnits: 50 });
    expect(min.commissionUnits).toBe(50);
    const max = calcCommissionUnits({ credits: 100, rateBps: 5000, allowFractionalCredits: true, maxUnits: 1000 });
    expect(max.commissionUnits).toBe(1000);
    const capped = calcCommissionUnits({ credits: 1, rateBps: 10000, allowFractionalCredits: true, minUnits: 500 });
    expect(capped.commissionUnits).toBe(100);
    expect(capped.platformRetainedUnits).toBe(0);
  });

  it("handles zero credits and clamps invalid rates", () => {
    expect(calcCommissionUnits({ credits: 0, rateBps: 2000, allowFractionalCredits: true }).commissionUnits).toBe(0);
    expect(calcCommissionUnits({ credits: 10, rateBps: 99_999, allowFractionalCredits: true }).commissionUnits).toBe(1000);
    expect(calcCommissionUnits({ credits: 10, rateBps: -5, allowFractionalCredits: true }).commissionUnits).toBe(0);
  });

  it("selects category rate override, then partner tier, then default", () => {
    const config = mergeReferralConfig({
      defaultCommissionBps: 1500,
      categoryRates: { Software: 3000 },
      tiers: [
        { id: "starter", name: "Starter", minApprovedLeads: 0, minUnlocks: 0, commissionBps: 2000 },
        { id: "gold", name: "Gold", minApprovedLeads: 50, minUnlocks: 25, commissionBps: 3000 },
      ],
    });
    expect(effectiveRateBps(config, "gold", "Software")).toEqual({ rateBps: 3000, source: "category", tierId: "gold" });
    expect(effectiveRateBps(config, "gold", "Retail")).toEqual({ rateBps: 3000, source: "tier", tierId: "gold" });
    expect(effectiveRateBps(config, "missing", "Retail")).toEqual({ rateBps: 2000, source: "tier", tierId: "starter" });
  });

  it("uses partner tier for future calculation and ignores later config changes", () => {
    const config = { referral: mergeReferralConfig({ tiers: [{ id: "gold", name: "Gold", minApprovedLeads: 0, minUnlocks: 0, commissionBps: 3000 }] }) } as PlatformConfig;
    const first = calcCommissionForPartner(config, { tier: "gold" }, "Retail", 2);
    expect(first.commissionUnits).toBe(60);
    const updated = { referral: mergeReferralConfig({ tiers: [{ id: "gold", name: "Gold", minApprovedLeads: 0, minUnlocks: 0, commissionBps: 5000 }] }) } as PlatformConfig;
    const second = calcCommissionForPartner(updated, { tier: "gold" }, "Retail", 2);
    expect(first.commissionUnits).toBe(60);
    expect(second.commissionUnits).toBe(100);
  });
});

describe("wallet and conversion math", () => {
  it("converts earnings units to paise and reserves units without float loss", () => {
    expect(unitsToPaise(40, 1000)).toBe(400);
    expect(unitsToPaise(1, 1000)).toBe(10);
    expect(reservationUnits(400, { creditToInrPaise: 1000 })).toBe(40);
    expect(reservationUnits(401, { creditToInrPaise: 1000 })).toBe(41);
    expect(formatUnits(40)).toBe("0.4");
    expect(formatPaise(400)).toBe("4.00");
  });

  it("keeps available balance non-negative after reservations and approval", () => {
    const wallet = { ...defaultWallet(), approvedUnits: 100, reservedUnits: 40 };
    expect(availableUnits(wallet)).toBe(60);
    // Partner credit value is capped at 500 paise (INR 5) to keep every sale profitable.
    expect(availablePaise(wallet, DEFAULT_REFERRAL_CONFIG)).toBe(300);
    const overReserved = { ...wallet, reservedUnits: 130 };
    expect(availableUnits(overReserved)).toBe(0);
  });

  it("supports tier eligibility without auto-verifying fraud", () => {
    expect(tierEligibility(DEFAULT_REFERRAL_CONFIG, 0, 0)).toBe("starter");
    expect(tierEligibility(DEFAULT_REFERRAL_CONFIG, 10, 5)).toBe("silver");
    expect(tierEligibility(DEFAULT_REFERRAL_CONFIG, 50, 25)).toBe("gold");
    expect(tierEligibility(DEFAULT_REFERRAL_CONFIG, 100, 100)).toBe("platinum");
    expect(tierEligibility(DEFAULT_REFERRAL_CONFIG, 100, 10)).toBe("silver");
  });
});

describe("duplicate detection keys", () => {
  it("normalizes email, phone, LinkedIn, website and company", () => {
    expect(normalizeEmail("  User@Example.COM ")).toBe("user@example.com");
    expect(normalizePhone("+91 98765 43210")).toBe("9876543210");
    expect(extractDomain("https://www.Example.com/about?x=1")).toBe("example.com");
    expect(normalizeLinkedIn("https://www.linkedin.com/in/Alice-Smith/")).toBe("alice-smith");
    expect(normalizeCompany("Acme Pvt. Ltd.")).toBe("acme pvt ltd");
  });

  it("builds stable registry keys", () => {
    const keys = buildDedupeKeys({ email: "A@b.com", phone: "+91 98765 43210", linkedinUrl: "https://linkedin.com/in/alice", website: "https://www.acme.com", companyName: "Acme Pvt Ltd" });
    expect(keys.keys).toEqual(["email:a@b.com", "phone:9876543210", "linkedin:alice", "domain:acme.com", "company:acme pvt ltd"]);
  });
});

describe("payout privacy helpers", () => {
  it("masks bank accounts and UPI IDs", () => {
    expect(maskAccountNumber("123456789012")).toBe("********9012");
    expect(maskUpi("alice.verma@okbank")).toBe("al*********@okbank");
    const bank = payoutSummary({ method: "bank", accountHolderName: "Alice", bankName: "HDFC", accountNumber: "123456789012", ifsc: "HDFC0001234", updatedAt: "2026-01-01" });
    expect(bank).not.toHaveProperty("accountNumber");
    expect(String(bank?.accountNumberMasked)).toContain("9012");
  });
});
