import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { formatMoney } from "./utils";

export type CurrencyCode =
  | "INR" | "USD" | "EUR" | "GBP" | "AED" | "SAR" | "AUD" | "CAD"
  | "SGD" | "JPY" | "CNY" | "CHF" | "NZD" | "ZAR" | "BRL" | "MXN"
  | "IDR" | "MYR" | "THB" | "VND" | "KRW" | "TRY" | "SEK" | "NOK"
  | "DKK" | "PLN" | "RUB" | "PKR" | "BDT" | "LKR" | "NGN" | "KES"
  | "EGP" | "ILS" | "HKD" | "TWD" | "PHP";

interface CurrencyInfo {
  code: CurrencyCode;
  label: string;
  // Indicative units per 1 INR. Final amount is confirmed by the administrator.
  perInr: number;
}

export const CURRENCIES: CurrencyInfo[] = [
  { code: "INR", label: "Indian Rupee", perInr: 1 },
  { code: "USD", label: "US Dollar", perInr: 0.012 },
  { code: "EUR", label: "Euro", perInr: 0.011 },
  { code: "GBP", label: "British Pound", perInr: 0.0095 },
  { code: "AED", label: "UAE Dirham", perInr: 0.044 },
  { code: "SAR", label: "Saudi Riyal", perInr: 0.045 },
  { code: "AUD", label: "Australian Dollar", perInr: 0.018 },
  { code: "CAD", label: "Canadian Dollar", perInr: 0.016 },
  { code: "SGD", label: "Singapore Dollar", perInr: 0.016 },
  { code: "JPY", label: "Japanese Yen", perInr: 1.8 },
  { code: "CNY", label: "Chinese Yuan", perInr: 0.087 },
  { code: "CHF", label: "Swiss Franc", perInr: 0.0105 },
  { code: "NZD", label: "New Zealand Dollar", perInr: 0.020 },
  { code: "ZAR", label: "South African Rand", perInr: 0.22 },
  { code: "BRL", label: "Brazilian Real", perInr: 0.06 },
  { code: "MXN", label: "Mexican Peso", perInr: 0.21 },
  { code: "IDR", label: "Indonesian Rupiah", perInr: 190 },
  { code: "MYR", label: "Malaysian Ringgit", perInr: 0.053 },
  { code: "THB", label: "Thai Baht", perInr: 0.41 },
  { code: "VND", label: "Vietnamese Dong", perInr: 300 },
  { code: "KRW", label: "South Korean Won", perInr: 16 },
  { code: "TRY", label: "Turkish Lira", perInr: 0.41 },
  { code: "SEK", label: "Swedish Krona", perInr: 0.13 },
  { code: "NOK", label: "Norwegian Krone", perInr: 0.13 },
  { code: "DKK", label: "Danish Krone", perInr: 0.083 },
  { code: "PLN", label: "Polish Zloty", perInr: 0.048 },
  { code: "RUB", label: "Russian Ruble", perInr: 1.1 },
  { code: "PKR", label: "Pakistani Rupee", perInr: 3.3 },
  { code: "BDT", label: "Bangladeshi Taka", perInr: 1.4 },
  { code: "LKR", label: "Sri Lankan Rupee", perInr: 3.5 },
  { code: "NGN", label: "Nigerian Naira", perInr: 18 },
  { code: "KES", label: "Kenyan Shilling", perInr: 1.55 },
  { code: "EGP", label: "Egyptian Pound", perInr: 0.58 },
  { code: "ILS", label: "Israeli Shekel", perInr: 0.044 },
  { code: "HKD", label: "Hong Kong Dollar", perInr: 0.094 },
  { code: "TWD", label: "New Taiwan Dollar", perInr: 0.39 },
  { code: "PHP", label: "Philippine Peso", perInr: 0.69 },
];

const RATE: Record<string, number> = Object.fromEntries(CURRENCIES.map((c) => [c.code, c.perInr]));

export function convertCurrency(amount: number, from: string, to: string): number | null {
  if (from === to) return amount;
  const fromRate = RATE[from];
  const toRate = RATE[to];
  if (!fromRate || !toRate) return null;
  const inr = amount / fromRate;
  return inr * toRate;
}

interface CurrencyContextValue {
  currency: CurrencyCode;
  setCurrency: (code: CurrencyCode) => void;
  currencies: CurrencyInfo[];
  formatPrice: (amount: number, sourceCurrency?: string) => string;
  convertedPrice: (amount: number, sourceCurrency?: string) => string | null;
}

const CurrencyContext = createContext<CurrencyContextValue | null>(null);
const STORAGE_KEY = "vbase:currency";

function readStoredCurrency(): CurrencyCode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY) as CurrencyCode | null;
    if (saved && CURRENCIES.some((c) => c.code === saved)) return saved;
  } catch {
    // ignore
  }
  return "INR";
}

export function CurrencyProvider({ children }: { children: ReactNode }) {
  const [currency, setCurrencyState] = useState<CurrencyCode>(readStoredCurrency);
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, currency);
    } catch {
      // ignore
    }
  }, [currency]);
  const setCurrency = useCallback((next: CurrencyCode) => setCurrencyState(next), []);
  const formatPrice = useCallback(
    (amount: number, sourceCurrency = "INR") => {
      const converted = convertCurrency(amount, sourceCurrency, currency);
      return formatMoney(converted === null ? amount : converted, converted === null ? sourceCurrency : currency);
    },
    [currency]
  );
  const convertedPrice = useCallback(
    (amount: number, sourceCurrency = "INR") => {
      if (sourceCurrency === currency) return null;
      const converted = convertCurrency(amount, sourceCurrency, currency);
      return converted === null ? null : formatMoney(converted, currency);
    },
    [currency]
  );
  const value = useMemo(
    () => ({ currency, setCurrency, currencies: CURRENCIES, formatPrice, convertedPrice }),
    [currency, setCurrency, formatPrice, convertedPrice]
  );
  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency(): CurrencyContextValue {
  const ctx = useContext(CurrencyContext);
  if (!ctx) {
    return {
      currency: "INR",
      setCurrency: () => undefined,
      currencies: CURRENCIES,
      formatPrice: (amount: number, sourceCurrency = "INR") => formatMoney(amount, sourceCurrency),
      convertedPrice: () => null,
    };
  }
  return ctx;
}
