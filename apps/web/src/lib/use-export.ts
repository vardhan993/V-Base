import { useCallback, useRef, useState } from "react";
import { normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";

/**
 * What an export task reports back: a row count, or an explicit message with a
 * tone (an empty result is informational, not a failure).
 */
export type ExportResult =
  | string
  | { message: string; tone?: "success" | "info" }
  | void;

function describe(result: ExportResult): { message: string; tone: "success" | "info" } {
  if (!result) return { message: "Export downloaded", tone: "success" };
  if (typeof result === "string") return { message: result, tone: "success" };
  return { message: result.message, tone: result.tone ?? "success" };
}

/**
 * One export at a time, with a busy flag and normalized errors.
 *
 * The task returns the success message (usually a row count), a message with a
 * tone, or nothing. A second click while the download is still running is
 * ignored instead of firing a duplicate request and toast. Failures go through
 * normalizeError so a FastAPI validation list never lands in a toast as
 * "[object Object]".
 */
export function useExport() {
  const [exporting, setExporting] = useState(false);
  const running = useRef(false);

  const runExport = useCallback(async (task: () => Promise<ExportResult>) => {
    if (running.current) return false;
    running.current = true;
    setExporting(true);
    try {
      const { message, tone } = describe(await task());
      toast(message, tone);
      return true;
    } catch (err) {
      toast(normalizeError(err), "error");
      return false;
    } finally {
      running.current = false;
      setExporting(false);
    }
  }, []);

  return { exporting, runExport };
}
