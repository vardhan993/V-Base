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
