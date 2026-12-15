"use client";

// One opportunity in the search/suggested grid. Two flavors:
//   · solicitation — posted on SAM.gov, shows the response deadline
//   · expiring_award — an existing award from USAspending nearing its period
//     of performance end, i.e. a recompete you can still shape. Shows months
//     to expiry instead of a close date, plus whether it's inside the 12–18
//     month capture window.

import Link from "next/link";
import type { OpportunitySummary } from "@/lib/types";
import { RECOMPETE_WINDOW } from "@/lib/types";
import BookmarkStar from "./BookmarkStar";
import Icon from "./Icon";
import ScoreBadge from "./ScoreBadge";

function inCaptureWindow(months: number): boolean {
  return months >= RECOMPETE_WINDOW.from && months <= RECOMPETE_WINDOW.to;
}

export const VEHICLE_HINT = "Usually only holders of this vehicle can bid.";

/** "Task order on Alliant 2", or the PIID when the name is unknown; null for
 *  standalone awards. */
export function vehicleLabel(o: OpportunitySummary): string | null {
  if (o.vehicle_name) return `Task order on ${o.vehicle_name}`;
  return o.vehicle_piid ? `Task order on vehicle ${o.vehicle_piid}` : null;
}

export default function OpportunityCard({ opp }: { opp: OpportunitySummary }) {
  const agencyLine = [opp.agency, opp.office, opp.naics ? `NAICS ${opp.naics}` : null]
    .filter(Boolean)
    .join(" · ");

  const isRecompete = opp.kind === "expiring_award" && opp.months_to_expiry !== null;
  const months = opp.months_to_expiry ?? 0;

  return (
    <Link
      href={`/opportunity/${opp.id}`}
      data-testid="opportunity-card"
      data-kind={opp.kind}
      className="block border border-[#d7dee6] bg-white p-4 transition-colors hover:border-[#16324f] hover:shadow-[0_4px_14px_rgba(22,50,79,.08)] sm:p-5"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          {isRecompete && (
            <span
              data-testid="recompete-tag"
              className={
                "mb-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide " +
                (inCaptureWindow(months)
                  ? "bg-[#fff3bf] text-[#6b4e00]"
                  : "bg-[#f5f7f9] text-[#51606f]")
              }
            >
              {inCaptureWindow(months) ? "Capture window" : "Expiring award"}
            </span>
          )}
          <h4 className="text-[15px] font-semibold leading-snug text-[#16324f]">{opp.title}</h4>
          <div className="mt-0.5 text-xs text-[#51606f]">{agencyLine}</div>
        </div>
        <div className="flex shrink-0 items-start gap-2">
          <BookmarkStar id={opp.id} />
          <ScoreBadge score={opp.fit_score} source={opp.fit_source} />
        </div>
      </div>

      <p className="mt-2 text-[13px] leading-relaxed text-[#1f2933]">{opp.description}</p>

      <div className="tabular mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#51606f]">
        {isRecompete ? (
          <span
            className={
              "flex items-center gap-1 " +
              (inCaptureWindow(months) ? "font-semibold text-[#16324f]" : "")
            }
            title={opp.expiry_date ? `Period of performance ends ${opp.expiry_date}` : undefined}
          >
            <Icon name="calendar" size={14} />
            Expires in {months} months
          </span>
        ) : (
          opp.days_to_close !== null && (
            <span className="flex items-center gap-1">
              <Icon name="clock" size={14} />
              {opp.days_to_close < 0
                ? "Closed"
                : opp.kind === "baa"
                  ? `AOI in ${opp.days_to_close} days`
                  : `Closes in ${opp.days_to_close} days`}
            </span>
          )
        )}
        {opp.est_value && (
          <span className="flex items-center gap-1">
            <Icon name="dollar" size={14} />
            {opp.est_value}
          </span>
        )}
        <span>{opp.incumbent ? `Incumbent: ${opp.incumbent}` : "Incumbent: none (new)"}</span>
        {isRecompete && vehicleLabel(opp) && (
          <span data-testid="vehicle-label" title={VEHICLE_HINT}>
            {vehicleLabel(opp)}
          </span>
        )}
      </div>
    </Link>
  );
}
