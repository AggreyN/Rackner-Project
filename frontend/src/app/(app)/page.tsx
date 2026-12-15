"use client";

// Overview — the home screen. Leads with the capture timeline (what needs
// you this month, what is drifting into the 12–18 mo capture window), then
// three short lists: tracked deadlines, best new matches, pipeline counts.

import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import CaptureTimeline, { deadlineMark, recompeteMark } from "@/components/CaptureTimeline";
import Icon from "@/components/Icon";
import { FitText } from "@/components/ScoreBadge";
import { useProfile } from "@/hooks/useProfile";
import { useTracked } from "@/hooks/useTracked";
import { getSuggested, searchOpportunities } from "@/lib/api";
import type { OpportunitySummary } from "@/lib/types";
import { PIPELINE_STAGES, RECOMPETE_WINDOW } from "@/lib/types";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

const STAGE_LABEL = Object.fromEntries(PIPELINE_STAGES.map((s) => [s.key, s.label]));

// Red/amber/green mean pursue / conditional / no-bid only; deadline urgency
// reads through weight instead.
function daysTone(days: number): string {
  return days <= 14 ? "font-bold text-[#16324f]" : "font-medium text-[#51606f]";
}

function Panel({
  title,
  action,
  children,
  testId,
}: {
  title: string;
  action?: { href: string; label: string };
  children: React.ReactNode;
  testId?: string;
}) {
  return (
    <section className="rounded-lg border border-[#d7dee6] bg-white px-5 py-4" data-testid={testId}>
      <div className="mb-1 flex items-baseline justify-between gap-3">
        <h2 className="text-base font-semibold text-[#16324f]">{title}</h2>
        {action && (
          <Link href={action.href} className="flex items-center gap-1 text-sm text-[#51606f] hover:text-[#16324f]">
            {action.label}
            <Icon name="forward" size={14} />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

function Row({
  href,
  title,
  sub,
  right,
}: {
  href: string;
  title: string;
  sub: string;
  right: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      className="-mx-2 flex items-center justify-between gap-4 rounded-md border-t border-[#eef2f5] px-2 py-2.5 first:border-t-0 hover:bg-[#f5f7f9]"
    >
      <span className="min-w-0">
        <span className="block truncate text-sm font-medium text-[#16324f]">{title}</span>
        <span className="block truncate text-xs text-[#51606f]">{sub}</span>
      </span>
      <span className="shrink-0">{right}</span>
    </Link>
  );
}

function Skeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-3 py-2" aria-hidden>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} className="h-9 animate-pulse rounded bg-[#eef2f5]" />
      ))}
    </div>
  );
}

export default function OverviewPage() {
  const router = useRouter();
  const { profile } = useProfile();
  const { tracked, loading: trackedLoading } = useTracked();
  const [query, setQuery] = useState("");
  const [suggested, setSuggested] = useState<OpportunitySummary[] | null>(null);
  const [recompetes, setRecompetes] = useState<OpportunitySummary[] | null>(null);
  const hasPlan = !!profile?.lifecycle;

  useEffect(() => {
    getSuggested({})
      .then(setSuggested)
      .catch(() => setSuggested([]));
  }, [hasPlan]);

  useEffect(() => {
    searchOpportunities("", { kinds: ["expiring_award"], expiring_from: 0, expiring_to: 24 })
      .then(setRecompetes)
      .catch(() => setRecompetes([]));
  }, []);

  const trackedIds = new Set(tracked.map((t) => t.opp.id));
  const open = tracked.filter(
    (t) => t.opp.days_to_close !== null && t.opp.days_to_close >= 0 && !["won", "lost", "no_bid"].includes(t.entry.stage)
  );
  const closing = [...open].sort((a, b) => a.opp.days_to_close! - b.opp.days_to_close!);
  const dueSoon = closing.filter((t) => t.opp.days_to_close! <= 14).length;
  const inWindow = (recompetes ?? []).filter(
    (o) =>
      o.months_to_expiry !== null &&
      o.months_to_expiry >= RECOMPETE_WINDOW.from &&
      o.months_to_expiry <= RECOMPETE_WINDOW.to
  ).length;

  const deadlineMarks = closing.map((t) => deadlineMark(t.opp.id, t.opp.title, t.opp.days_to_close!));
  const recompeteMarks = (recompetes ?? [])
    .filter((o) => o.months_to_expiry !== null && o.months_to_expiry >= 0)
    .map((o) => recompeteMark(o.id, o.title, o.months_to_expiry!, trackedIds.has(o.id)));

  const matches = (suggested ?? []).slice(0, 5);
  const counts = PIPELINE_STAGES.map((s) => ({
    ...s,
    n: tracked.filter((t) => t.entry.stage === s.key).length,
  }));
  const activeStages = counts.filter((s) => !s.decided);
  const decided = counts.filter((s) => s.decided).reduce((sum, s) => sum + s.n, 0);
  const maxCount = Math.max(1, ...activeStages.map((s) => s.n));

  const summary = [
    tracked.length === 0
      ? "Nothing tracked yet"
      : `${dueSoon} deadline${dueSoon === 1 ? "" : "s"} in the next 14 days`,
    recompetes !== null && `${inWindow} recompete${inWindow === 1 ? "" : "s"} in the capture window`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <main className="flex-1 px-4 pb-12 pt-6 sm:px-8">
      <div className="max-w-[1180px]">
        <header className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-[#16324f]" data-testid="welcome">
              {greeting()}
            </h1>
            <p className="mt-1 text-sm text-[#51606f]">{summary}</p>
          </div>
          <form
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              router.push(`/search?q=${encodeURIComponent(query)}`);
            }}
            className="md:w-[400px]"
          >
            <label className="flex items-center gap-2.5 rounded-lg border border-[#d7dee6] bg-white px-3.5 py-2.5 focus-within:border-[#16324f] focus-within:shadow-[0_0_0_3px_#e3e9f0]">
              <Icon name="search" className="shrink-0 text-[#51606f]" />
              <span className="sr-only">Search opportunities</span>
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search opportunities, agencies, NAICS…"
                className="w-full bg-transparent text-sm focus:outline-none"
              />
            </label>
          </form>
        </header>

        <div className="mt-5">
          <CaptureTimeline
            deadlines={deadlineMarks}
            recompetes={recompeteMarks}
            loading={trackedLoading || recompetes === null}
          />
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1.15fr)_minmax(0,0.9fr)]">
          <Panel title="Closing soon" action={{ href: "/pipeline", label: "Pipeline" }} testId="closing-soon">
            {trackedLoading ? (
              <Skeleton />
            ) : closing.length === 0 ? (
              <p className="py-2 text-sm leading-relaxed text-[#51606f]">
                {tracked.length === 0 ? (
                  <>
                    Star opportunities in <Link href="/search" className="text-[#16324f] underline">Search</Link> to
                    follow their deadlines here.
                  </>
                ) : (
                  "None of your tracked opportunities has an open deadline."
                )}
              </p>
            ) : (
              closing.slice(0, 5).map(({ opp, entry }) => (
                <Row
                  key={opp.id}
                  href={`/opportunity/${opp.id}`}
                  title={opp.title}
                  sub={`${opp.agency} · ${STAGE_LABEL[entry.stage]}`}
                  right={
                    <span className={`tabular text-sm ${daysTone(opp.days_to_close!)}`}>
                      {opp.days_to_close} day{opp.days_to_close === 1 ? "" : "s"}
                    </span>
                  }
                />
              ))
            )}
          </Panel>

          <Panel
            title={hasPlan ? "Top matches" : "Newest opportunities"}
            action={{ href: "/search", label: "Search" }}
            testId="top-matches"
          >
            {suggested === null ? (
              <Skeleton />
            ) : matches.length === 0 ? (
              <p className="py-2 text-sm text-[#51606f]">No suggestions right now.</p>
            ) : (
              <>
                {matches.map((o) => (
                  <Row
                    key={o.id}
                    href={`/opportunity/${o.id}`}
                    title={o.title.replace(/\s*\(expiring\)\s*$/i, "")}
                    sub={[
                      o.kind === "expiring_award" ? `Recompete · ${o.months_to_expiry} mo` : o.agency,
                      o.est_value,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                    right={<FitText score={o.fit_score} source={o.fit_source} />}
                  />
                ))}
                {!hasPlan && (
                  <p className="mt-2 text-xs text-[#51606f]">
                    <Link href="/settings" className="text-[#16324f] underline">Add your lifecycle plan</Link> to
                    rank these by fit.
                  </p>
                )}
              </>
            )}
          </Panel>

          <Panel title="Pipeline" action={{ href: "/pipeline", label: "Board" }} testId="pipeline-summary">
            {activeStages.map((s) => (
              <Link
                key={s.key}
                href="/pipeline"
                className="block border-t border-[#eef2f5] py-2 first:border-t-0"
              >
                <span className="flex justify-between text-sm text-[#16324f]">
                  {s.label}
                  <span className="tabular font-semibold">{s.n}</span>
                </span>
                <span className="mt-1.5 block h-1.5 rounded-full bg-[#eef2f5]">
                  <span
                    className="block h-1.5 rounded-full bg-[#16324f]"
                    style={{ width: `${(s.n / maxCount) * 100}%` }}
                  />
                </span>
              </Link>
            ))}
            <p className="tabular mt-2 text-xs text-[#51606f]">{decided} decided (won, lost or no-bid)</p>
          </Panel>
        </div>
      </div>
    </main>
  );
}
