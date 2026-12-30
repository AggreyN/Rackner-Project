"use client";

// Pipeline entries joined to their opportunity summaries. Each id resolves
// once through a peek (no SAM.gov call, no AI analysis: nobody opened it). An
// id that no longer exists (404) is dropped; any other failure is counted, so
// a page never passes off a partial list as the whole pipeline.

import { useEffect, useState } from "react";
import { peekOpportunity } from "@/lib/api";
import { usePipeline } from "@/lib/bookmarks";
import type { OpportunitySummary, PipelineEntry } from "@/lib/types";

export interface Tracked {
  entry: PipelineEntry;
  opp: OpportunitySummary;
}

export function useTracked(): { tracked: Tracked[]; loading: boolean; failed: number } {
  const entries = usePipeline();
  const [opps, setOpps] = useState<Record<string, OpportunitySummary | "gone" | "failed">>({});

  const missing = entries.map((e) => e.opportunity_id).filter((id) => !(id in opps));
  const missingKey = missing.join(",");

  useEffect(() => {
    if (!missingKey) return;
    let cancelled = false;
    Promise.all(
      missingKey.split(",").map((id) =>
        peekOpportunity(id)
          .then((o) => [id, o] as const)
          .catch((e) => [id, e?.status === 404 ? "gone" : "failed"] as const)
      )
    ).then((pairs) => {
      if (!cancelled) setOpps((prev) => ({ ...prev, ...Object.fromEntries(pairs) }));
    });
    return () => {
      cancelled = true;
    };
  }, [missingKey]);

  const tracked = entries.flatMap((entry) => {
    const opp = opps[entry.opportunity_id];
    return typeof opp === "object" ? [{ entry, opp }] : [];
  });
  const failed = entries.filter((e) => opps[e.opportunity_id] === "failed").length;
  return { tracked, loading: missing.length > 0, failed };
}
