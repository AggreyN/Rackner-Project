"use client";

// Recompetes — awards from USAspending whose period of performance ends in
// the next 24 months. Each row carries a runway track, and the 12–18 mo
// capture window is shaded in every track, so the window reads as one band
// down the page (the same band as the Overview timeline).

import { useEffect, useState } from "react";
import Link from "next/link";
import BookmarkStar from "@/components/BookmarkStar";
import { vehicleLabel, VEHICLE_HINT } from "@/components/OpportunityCard";
import { FitText } from "@/components/ScoreBadge";
import { getRecompetes } from "@/lib/api";
import type { OpportunitySummary } from "@/lib/types";
import { RECOMPETE_WINDOW } from "@/lib/types";

const RUNWAY = 24; // months shown on each track

const VIEWS = [
  { key: "all", label: "All · 24 mo", test: () => true },
  {
    key: "window",
    label: `Capture window · ${RECOMPETE_WINDOW.from}–${RECOMPETE_WINDOW.to} mo`,
    test: (m: number) => m >= RECOMPETE_WINDOW.from && m <= RECOMPETE_WINDOW.to,
  },
  { key: "late", label: `Under ${RECOMPETE_WINDOW.from} mo`, test: (m: number) => m < RECOMPETE_WINDOW.from },
  { key: "early", label: `Over ${RECOMPETE_WINDOW.to} mo`, test: (m: number) => m > RECOMPETE_WINDOW.to },
] as const;

type ViewKey = (typeof VIEWS)[number]["key"];

function money(v: number | null): string {
  if (v === null) return "—";
  return v >= 1e6 ? `$${(v / 1e6).toFixed(1)}M` : `$${Math.round(v / 1e3)}K`;
}

// The shaded band says "in the window"; colour only separates in (navy)
// from out (muted). Band colours stay reserved for fit.
function tone(months: number): string {
  return months >= RECOMPETE_WINDOW.from && months <= RECOMPETE_WINDOW.to ? "#16324f" : "#7b8794";
}

function Track({ months }: { months: number }) {
  const pct = (m: number) => `${(Math.min(m, RUNWAY) / RUNWAY) * 100}%`;
  return (
    <div className="relative h-7" aria-hidden>
      <div
        className="absolute inset-y-0 bg-[#fff8dc]"
        style={{ left: pct(RECOMPETE_WINDOW.from), width: pct(RECOMPETE_WINDOW.to - RECOMPETE_WINDOW.from) }}
      />
      <div className="absolute inset-x-0 top-1/2 border-t border-[#dfe5eb]" />
      <span
        className="absolute top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white"
        style={{ left: pct(months), background: tone(months), boxShadow: `0 0 0 1px ${tone(months)}` }}
      />
    </div>
  );
}

export default function RecompetesPage() {
  const [rows, setRows] = useState<OpportunitySummary[] | null>(null);
  const [error, setError] = useState(false);
  const [view, setView] = useState<ViewKey>("all");

  useEffect(() => {
    getRecompetes()
      .then((r) =>
        setRows(r.filter((o) => o.months_to_expiry !== null).sort((a, b) => a.months_to_expiry! - b.months_to_expiry!))
      )
      .catch(() => {
        setError(true);
        setRows([]);
      });
  }, []);

  const all = rows ?? [];
  const active = VIEWS.find((v) => v.key === view)!;
  const shown = all.filter((o) => active.test(o.months_to_expiry!));
  const inWindow = all.filter((o) => VIEWS[1].test(o.months_to_expiry!)).length;

  return (
    <main className="flex-1 px-4 pb-12 pt-6 sm:px-8">
      <div className="max-w-[1180px]">
        <h1 className="text-2xl font-semibold text-[#16324f]">Recompetes</h1>
        <p className="mt-1 max-w-2xl text-sm leading-relaxed text-[#51606f]">
          A sample of contracts worth $250K or more ending in the next 24 months, from USAspending, in
          your plan&apos;s NAICS codes (IT services without a plan). There are more: search a keyword
          and choose the recompete timing to look further. The shaded band is
          the capture window: early enough to meet the contracting officer and shape the requirement
          before the RFP posts.
        </p>

        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Filter by time to expiry" className="flex flex-wrap gap-1.5">
            {VIEWS.map((v) => {
              const n = all.filter((o) => v.test(o.months_to_expiry!)).length;
              return (
                <button
                  key={v.key}
                  onClick={() => setView(v.key)}
                  aria-pressed={view === v.key}
                  data-testid={`recompete-view-${v.key}`}
                  className={
                    "rounded-full border px-3 py-1.5 text-sm " +
                    (view === v.key
                      ? "border-[#16324f] bg-[#16324f] font-semibold text-white"
                      : "border-[#d7dee6] bg-white text-[#16324f] hover:border-[#16324f]")
                  }
                >
                  {v.label} <span className="tabular opacity-75">{rows ? n : ""}</span>
                </button>
              );
            })}
          </div>
          {rows && (
            <p className="tabular text-sm text-[#51606f]">
              {all.length} sampled · {inWindow} of them in the capture window
            </p>
          )}
        </div>

        <section className="mt-4 overflow-hidden rounded-lg border border-[#d7dee6] bg-white" data-testid="recompete-table">
          <div className="hidden grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_90px_minmax(0,1.6fr)_70px_70px_36px] items-end gap-4 border-b border-[#d7dee6] bg-[#f8fafb] px-5 py-2.5 text-xs font-semibold text-[#51606f] md:grid">
            <span>Contract</span>
            <span>Incumbent</span>
            <span className="text-right">Current value</span>
            <span className="tabular relative h-4">
              {[0, RECOMPETE_WINDOW.from, RECOMPETE_WINDOW.to, RUNWAY].map((m) => (
                <span
                  key={m}
                  className={
                    "absolute whitespace-nowrap " + (m === 0 ? "" : m === RUNWAY ? "-translate-x-full" : "-translate-x-1/2")
                  }
                  style={{ left: `${(m / RUNWAY) * 100}%` }}
                >
                  {m === 0 ? "Now" : m === RUNWAY ? `${m} mo` : m}
                </span>
              ))}
            </span>
            <span className="text-right">Expires</span>
            <span className="text-right">Fit</span>
            <span className="sr-only">Track</span>
          </div>

          {rows === null ? (
            <div className="space-y-3 p-5" aria-hidden>
              {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-10 animate-pulse rounded bg-[#eef2f5]" />
              ))}
            </div>
          ) : shown.length === 0 ? (
            <p className="p-6 text-sm text-[#51606f]">
              {error
                ? "Couldn't load expiring awards from USAspending. Try again in a minute."
                : "None of the sampled contracts end in this range."}
            </p>
          ) : (
            shown.map((o) => {
              const m = o.months_to_expiry!;
              return (
                <div
                  key={o.id}
                  data-testid="recompete-row"
                  className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 gap-y-2 border-t border-[#eef2f5] px-5 py-3 first:border-t-0 hover:bg-[#fafbfc] md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.2fr)_90px_minmax(0,1.6fr)_70px_70px_36px]"
                >
                  <div className="min-w-0">
                    <Link href={`/opportunity/${o.id}`} className="block truncate text-sm font-semibold text-[#16324f] hover:underline">
                      {o.title.replace(/\s*\(expiring\)\s*$/i, "")}
                    </Link>
                    <span className="block truncate text-xs text-[#51606f]">{o.agency}</span>
                    {vehicleLabel(o) && (
                      <span data-testid="vehicle-label" title={VEHICLE_HINT} className="block truncate text-xs text-[#51606f]">
                        {vehicleLabel(o)}
                      </span>
                    )}
                    <span className="mt-0.5 flex items-baseline gap-2 text-xs text-[#51606f] md:hidden">
                      <span className="tabular shrink-0 font-medium text-[#16324f]">
                        {money(o.current_award_value)}
                      </span>
                      <span className="min-w-0 truncate">{o.incumbent ?? "No incumbent listed"}</span>
                      <span className="ml-auto shrink-0">
                        <FitText score={o.fit_score} source={o.fit_source} />
                      </span>
                    </span>
                  </div>
                  <span className="hidden truncate text-sm text-[#16324f] md:block">{o.incumbent ?? "—"}</span>
                  <span className="tabular hidden text-right text-sm text-[#16324f] md:block">{money(o.current_award_value)}</span>
                  <div className="order-last col-span-3 md:order-none md:col-span-1">
                    <Track months={m} />
                  </div>
                  <span className="tabular text-right text-sm font-semibold" style={{ color: tone(m) }}>
                    {m} mo
                  </span>
                  <span className="hidden text-right md:block">
                    <FitText score={o.fit_score} source={o.fit_source} />
                  </span>
                  <span className="flex justify-end">
                    <BookmarkStar id={o.id} />
                  </span>
                </div>
              );
            })
          )}
        </section>
      </div>
    </main>
  );
}
