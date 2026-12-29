import { describe, expect, it } from "vitest";
import { DEFAULT_REFERRAL_CONFIG, mergeReferralConfig } from "../src/lib/config";
import {
  calcPurchaseCommissionUnits,
  customerReferralRateBps,
  customerReferralRecurringAllowed,
  isRecurringPurchaseType,
  isSelfReferral,
  isWithinCustomerReferralEligibility,
  isWithinRecurringDuration,
} from "../src/lib/referral";

describe("customer referral helpers", () => {
  it("detects self referral by uid or email", () => {
    expect(isSelfReferral({ uid: "u1", email: "a@b.com" }, "u1", "x@y.com")).toBe(true);
    expect(isSelfReferral({ uid: "u2", email: "a@b.com" }, "u3", "A@B.com")).toBe(true);
    expect(isSelfReferral({ uid: "u2", email: "a@b.com" }, "u3", "x@y.com")).toBe(false);
  });

  it("resolves customer referral rate by type or default", () => {
    const config = mergeReferralConfig({
      customerReferralRateBps: 1000,
      customerReferralRatesByType: { subscription: 1500 },
    });
    expect(customerReferralRateBps(config, "credit")).toBe(1000);
    expect(customerReferralRateBps(config, "subscription")).toBe(1500);
  });

  it("checks eligibility window", () => {
    const now = "2026-06-01T00:00:00.000Z";
    expect(isWithinCustomerReferralEligibility("2026-01-01T00:00:00.000Z", 365, now)).toBe(true);
    expect(isWithinCustomerReferralEligibility("2024-01-01T00:00:00.000Z", 30, now)).toBe(false);
    expect(isWithinCustomerReferralEligibility("", 30, now)).toBe(false);
  });

  it("calculates purchase commission units from paise", () => {
    // 500000 paise (5000 INR) at 10% with 1000 paise/credit => 50000 paise commission => 5 credits => 500 units
    expect(calcPurchaseCommissionUnits(500000, 1000, 1000)).toBe(5000);
    expect(calcPurchaseCommissionUnits(0, 1000, 1000)).toBe(0);
  });

  it("merges customer referral defaults", () => {
    const config = mergeReferralConfig({});
    expect(config.customerReferralEnabled).toBe(true);
    expect(config.customerReferralRateBps).toBe(DEFAULT_REFERRAL_CONFIG.customerReferralRateBps);
    expect(config.customerReferralEligibilityDays).toBe(365);
  });

  it("detects recurring purchase types", () => {
    expect(isRecurringPurchaseType("renewal_monthly")).toBe(true);
    expect(isRecurringPurchaseType("subscription_annual")).toBe(true);
    expect(isRecurringPurchaseType("credit")).toBe(false);
  });

  it("checks recurring duration window", () => {
    const now = "2026-06-01T00:00:00.000Z";
    expect(isWithinRecurringDuration("2026-01-01T00:00:00.000Z", 12, now)).toBe(true);
    expect(isWithinRecurringDuration("2024-01-01T00:00:00.000Z", 1, now)).toBe(false);
  });

  it("allows recurring commission only within limits", () => {
    const config = mergeReferralConfig({
      customerReferralRecurringEnabled: true,
      customerReferralEligibilityDays: 365,
      customerReferralRecurringDurationMonths: 12,
      customerReferralMaxRenewals: 2,
    });
    const attributedAt = "2026-01-01T00:00:00.000Z";
    const now = "2026-02-01T00:00:00.000Z";
    expect(customerReferralRecurringAllowed(config, attributedAt, 0, "renewal_monthly", now)).toBe(true);
    expect(customerReferralRecurringAllowed(config, attributedAt, 2, "renewal_monthly", now)).toBe(false);
    const disabled = mergeReferralConfig({ customerReferralRecurringEnabled: false });
    expect(customerReferralRecurringAllowed(disabled, attributedAt, 0, "renewal_monthly", now)).toBe(false);
    expect(customerReferralRecurringAllowed(config, attributedAt, 0, "credit", now)).toBe(true);
  });
});