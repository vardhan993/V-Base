// Formatting and integer conversion helpers for the referral partner system.
// Financial values use integers: credits are whole units, earnings are stored
// in 1/100 credit units, and money is stored in paise.

export const UNITS_PER_CREDIT = 100;

export function formatUnits(units: number | undefined | null, suffix = ""): string {
  const n = Math.round(Number(units) || 0);
  const sign = n < 0 ? "-" : "";
  const abs = Math.abs(n);
  const whole = Math.floor(abs / UNITS_PER_CREDIT);
  const frac = abs % UNITS_PER_CREDIT;
  const value = `${sign}${whole.toLocaleString("en-IN")}${frac ? `.${String(frac).padStart(2, "0").replace(/0$/, "")}` : ""}`;
  return suffix ? `${value} ${suffix}` : value;
}

export function formatPaiseToInr(paise: number | undefined | null): string {
  const n = Math.round(Number(paise) || 0);
  try {
    return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n / 100);
  } catch {
    return `₹${(n / 100).toFixed(2)}`;
  }
}

export function unitsToPaise(units: number, creditToInrPaise: number): number {
  return Math.floor((Math.max(0, Math.round(units)) * Math.max(0, Math.round(creditToInrPaise))) / UNITS_PER_CREDIT);
}

export function formatUnitsInr(units: number, creditToInrPaise: number): string {
  return formatPaiseToInr(unitsToPaise(units, creditToInrPaise));
}

export function formatBps(bps: number | undefined | null): string {
  const n = Number(bps) || 0;
  const pct = n / 100;
  return `${Number.isInteger(pct) ? pct : pct.toFixed(2).replace(/0+$/, "").replace(/\.$/, "")}%`;
}

export function percentToBps(value: string | number): number {
  const n = typeof value === "number" ? value : Number(String(value).replace(/%/g, "").trim());
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}

// Convert a decimal string of credits (max 2 decimals) to integer units without
// floating-point money arithmetic.
export function creditsToUnits(value: string | number): number {
  const raw = String(value).trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  const negative = raw.startsWith("-");
  const [whole, frac = ""] = raw.replace("-", "").split(".");
  const units = Number(whole) * UNITS_PER_CREDIT + Number((frac + "00").slice(0, 2));
  return negative ? -units : units;
}

// Convert an INR amount string (max 2 decimals) to integer paise.
export function inrToPaise(value: string | number): number {
  const raw = String(value).trim().replace(/,/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(raw)) return NaN;
  const [whole, frac = ""] = raw.split(".");
  return Number(whole) * 100 + Number((frac + "00").slice(0, 2));
}

export function paiseToInrInput(paise: number | undefined | null): string {
  const n = Math.max(0, Math.round(Number(paise) || 0));
  return `${Math.floor(n / 100)}${n % 100 ? `.${String(n % 100).padStart(2, "0")}` : ""}`;
}

export function unitsToCreditsInput(units: number | undefined | null): string {
  const n = Math.max(0, Math.round(Number(units) || 0));
  return formatUnits(n).replace(/,/g, "");
}

export function partnerStatusTone(status: string): "slate" | "green" | "amber" | "red" | "indigo" {
  switch (status) {
    case "active":
    case "approved":
    case "paid":
      return "green";
    case "pending":
    case "submitted":
    case "under_review":
      return "amber";
    case "rejected":
    case "suspended":
    case "failed":
      return "red";
    case "duplicate":
    case "reversed":
      return "slate";
    default:
      return "indigo";
  }
}

export function leadStatusLabel(status: string): string {
  switch (status) {
    case "submitted":
      return "Submitted";
    case "under_review":
      return "Under Review";
    case "approved":
      return "Approved";
    case "rejected":
      return "Rejected";
    case "duplicate":
      return "Duplicate";
    case "suspended":
      return "Suspended";
    default:
      return status || "—";
  }
}

export function txTypeLabel(type: string): string {
  const map: Record<string, string> = {
    contributor_commission: "Contributor commission",
    commission_approval: "Commission approval",
    withdrawal_request: "Withdrawal request",
    withdrawal_approval: "Withdrawal approval",
    withdrawal_payment: "Withdrawal payment",
    admin_adjustment: "Admin adjustment",
    reversal: "Reversal",
    refund: "Refund",
    contact_unlock: "Contact unlock",
    credit_purchase: "Credit purchase",
    admin_credit_allocation: "Admin credit allocation",
  };
  return map[type] || type.replace(/_/g, " ");
}
