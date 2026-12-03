import { useCallback, useEffect, useState } from "react";
import { api, normalizeError } from "@/lib/api";
import { toast } from "@/lib/store";
import type { Pipeline } from "@/lib/crm-api";

/**
 * Load the workspace's pipelines and pick a default (`is_default`, else first).
 *
 * The deals board, the deal detail page and the deal importer all need the same
 * list plus the same "default pipeline" rule, so it lives here once. It always
 * fetches on mount: pipeline counts and names change as deals move, and a
 * module-level cache would show a stale selector after creating a pipeline.
 */
export function usePipelines(initialId: number | null = null) {
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [pipelineId, setPipelineId] = useState<number | null>(initialId);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (): Promise<Pipeline[]> => {
    const data = await api.get<{ items: Pipeline[] }>("/pipelines");
    return data.items ?? [];
  }, []);

  const reload = useCallback(async () => {
    try {
      const items = await load();
      setPipelines(items);
      setPipelineId((current) => current ?? items.find((p) => p.is_default)?.id ?? items[0]?.id ?? null);
    } catch (err) {
      toast(normalizeError(err), "error");
    } finally {
      setLoading(false);
    }
  }, [load]);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { pipelines, pipelineId, setPipelineId, loading, reload };
}
