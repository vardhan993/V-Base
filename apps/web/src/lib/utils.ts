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
 * One sentence for a distribution chart (industry, department, city, size...).
 *
 * A chart draws only the rows that have a value, so without this line the rest
 * of the base looks absent and the base looks far smaller than it is. Both the
 * dashboard and the Analytics page call this, so they cannot say different
 * numbers.
 */
/**
 * Subtitle for a chart that draws only the first few of many values.
 *
 * "Top cities" does not say that 2,790 more exist. Returns undefined when
 * every value is drawn, so the plain subtitle stays.
 */
export function topValuesLabel(
  data: { distinct?: number } | null | undefined,
  plural: string,
  shown: number,
): string | undefined {
  const distinct = data?.distinct ?? 0;
  if (distinct <= shown) return undefined;
  return `Top ${shown} of ${distinct.toLocaleString()} ${plural}`;
}

export function missingValueNote(
  data: { unset?: number; total?: number } | null | undefined,
  plural: string,
  field: string,
): string | undefined {
  const unset = data?.unset ?? 0;
  const total = data?.total ?? 0;
  if (!total) return undefined;
  if (!unset) return `None of the ${total.toLocaleString()} ${plural} are missing ${field}.`;
  const percent = Math.round((unset / total) * 100);
  return `${unset.toLocaleString()} of ${total.toLocaleString()} ${plural} have no ${field} (${percent}%).`;
}
