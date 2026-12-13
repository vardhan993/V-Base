import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Parse a numeric string from a URL param or `<select>` value.
 *
 * `Number("")` is 0 and `Number("abc")` is NaN, and both end up in API query
 * strings as `pipeline_id=0` / `pipeline_id=NaN`. This returns the fallback
 * instead so unparseable input is never sent to the server.
 */
export function toInt(value: string | null | undefined, fallback: number | null = null): number | null {
  if (value === null || value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * One sentence for the "Companies by industry" chart.
 *
 * The chart draws only companies that have an industry, so without this line
 * the rest of the base looks absent and the base looks far smaller than it is.
 * The dashboard card and the Analytics page share this so both say the same.
 */
export function industryCoverageNote(
  data?: { unset_count?: number; total_companies?: number } | null,
): string | undefined {
  const unset = data?.unset_count ?? 0;
  const total = data?.total_companies ?? 0;
  if (!total) return undefined;
  if (!unset) return `All ${total.toLocaleString()} companies have an industry.`;
  const percent = Math.round((unset / total) * 100);
  return `${unset.toLocaleString()} of ${total.toLocaleString()} companies have no industry (${percent}%).`;
}
