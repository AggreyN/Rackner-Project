"use client";

// Pipeline entries joined to their opportunity summaries. Each id resolves
// once through GET /opportunities/{id} (cached server-side); an id that no
// longer resolves (e.g. an imported doc cleared by a mock reset) is dropped.

import { useEffect, useState } from "react";
import { getOpportunity } from "@/lib/api";
import { usePipeline } from "@/lib/bookmarks";
import type { OpportunitySummary, PipelineEntry } from "@/lib/types";

export interface Tracked {
  entry: PipelineEntry;
  opp: OpportunitySummary;
}

export function useTracked(): { tracked: Tracked[]; loading: boolean } {
  const entries = usePipeline();
  const [opps, setOpps] = useState<Record<string, OpportunitySummary | null>>({});

  const missing = entries.map((e) => e.opportunity_id).filter((id) => !(id in opps));
  const missingKey = missing.join(",");

  useEffect(() => {
    if (!missingKey) return;
    let cancelled = false;
    Promise.all(
      missingKey.split(",").map((id) =>
        getOpportunity(id)
          .then((o) => [id, o] as const)
          .catch(() => [id, null] as const)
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
    return opp ? [{ entry, opp }] : [];
  });
  return { tracked, loading: missing.length > 0 };
}
