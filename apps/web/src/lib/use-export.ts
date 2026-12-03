import { useCallback, useRef, useState } from "react";
import { normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";

/**
 * One export at a time, with a busy flag and normalized errors.
 *
 * The task returns the success message (usually a row count) or nothing. A
 * second click while the download is still running is ignored instead of firing
 * a duplicate request and toast. Failures go through normalizeError so a
 * FastAPI validation list never lands in a toast as "[object Object]".
 */
export function useExport() {
  const [exporting, setExporting] = useState(false);
  const running = useRef(false);

  const runExport = useCallback(async (task: () => Promise<string | void>) => {
    if (running.current) return false;
    running.current = true;
    setExporting(true);
    try {
      const message = await task();
      toast(message || "Export downloaded", "success");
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
