"use client";

// Pipeline — every tracked opportunity on a board by capture stage. Moving
// a card is a plain select (keyboard- and screen-reader-friendly, no drag
// library); notes save when the field loses focus. Starring anywhere in the
// app adds a card to Watching.

import { useState } from "react";
import Link from "next/link";
import Icon from "@/components/Icon";
import { FitText } from "@/components/ScoreBadge";
import StageSelect from "@/components/StageSelect";
import { useTracked, type Tracked } from "@/hooks/useTracked";
import { toggleBookmark, updateEntry } from "@/lib/bookmarks";
import { downloadPipelineCsv } from "@/lib/pipelineCsv";
import type { OpportunitySummary, PipelineStage } from "@/lib/types";

const COLUMNS: Array<{ id: string; label: string; stages: PipelineStage[]; hint: string }> = [
  { id: "watching", label: "Watching", stages: ["watching"], hint: "Starred, not yet assessed" },
  { id: "qualifying", label: "Qualifying", stages: ["qualifying"], hint: "Reading the analysis, checking fit" },
  { id: "pursuing", label: "Pursuing", stages: ["pursuing"], hint: "Capture or proposal under way" },
  { id: "submitted", label: "Submitted", stages: ["submitted"], hint: "Waiting on award" },
  { id: "decided", label: "Decided", stages: ["won", "lost", "no_bid"], hint: "Won, lost or no-bid" },
];

function clock(o: OpportunitySummary): { text: string; tone: string } {
  if (o.kind === "expiring_award" && o.months_to_expiry !== null) {
    return { text: `Expires in ${o.months_to_expiry} mo`, tone: "text-[#51606f]" };
  }
  if (o.days_to_close === null) return { text: "No deadline posted", tone: "text-[#51606f]" };
  if (o.days_to_close < 0) return { text: "Closed", tone: "text-[#51606f]" };
  // Urgency by weight; band colours stay reserved for fit.
  const tone = o.days_to_close <= 14 ? "font-bold text-[#16324f]" : "text-[#16324f]";
  return { text: `${o.kind === "baa" ? "AOI" : "Closes"} in ${o.days_to_close} days`, tone };
}

function urgency(o: OpportunitySummary): number {
  if (o.days_to_close !== null && o.days_to_close >= 0) return o.days_to_close;
  if (o.months_to_expiry !== null) return o.months_to_expiry * 30.44;
  return Number.MAX_SAFE_INTEGER;
}

function Card({
  item,
  draft,
  setDraft,
}: {
  item: Tracked;
  draft: string | undefined; // the note being edited; undefined = not editing
  setDraft: (text: string | undefined) => void;
}) {
  const { opp, entry } = item;
  const due = clock(opp);

  return (
    <article
      data-testid="pipeline-card"
      data-stage={entry.stage}
      className="rounded-md border border-[#d7dee6] bg-white p-3.5 shadow-[0_1px_2px_rgba(22,50,79,.05)]"
    >
      <Link
        href={`/opportunity/${opp.id}`}
        className="block text-sm font-semibold leading-snug text-[#16324f] hover:underline"
      >
        {opp.title.replace(/\s*\(expiring\)\s*$/i, "")}
      </Link>
      <p className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2 text-xs text-[#51606f]">
        <span className="min-w-0">
          {opp.agency}
          {opp.kind === "expiring_award" ? " · Recompete" : ""}
        </span>
        <span className="ml-auto">
          <FitText score={opp.fit_score} source={opp.fit_source} />
        </span>
      </p>
      <p className={`tabular mt-2 flex items-center gap-1.5 text-xs font-medium ${due.tone}`}>
        <Icon name={opp.kind === "expiring_award" ? "calendar" : "clock"} size={14} />
        {due.text}
      </p>

      {draft !== undefined ? (
        <textarea
          autoFocus
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={async () => {
            setDraft(undefined);
            if (draft === entry.note) return;
            // Not saved: reopen the box with the text still in it.
            if (!(await updateEntry(opp.id, { note: draft }))) setDraft(draft);
          }}
          rows={3}
          maxLength={4000}
          aria-label={`Note for ${opp.title}`}
          placeholder="Teaming partners, questions for the CO, next step…"
          className="mt-2.5 w-full resize-y rounded border border-[#16324f] px-2 py-1.5 text-sm text-[#16324f] focus:outline-none"
        />
      ) : entry.note ? (
        <button
          onClick={() => setDraft(entry.note)}
          className="mt-2.5 w-full whitespace-pre-line rounded bg-[#f5f7f9] px-2 py-1.5 text-left text-sm text-[#16324f] hover:bg-[#eef2f5]"
          title="Edit note"
        >
          {entry.note}
        </button>
      ) : null}

      <div className="mt-3 flex items-center gap-2 border-t border-[#eef2f5] pt-2.5">
        <StageSelect
          id={opp.id}
          stage={entry.stage}
          label="Stage"
          testId="stage-select"
          className="min-w-0 flex-1"
        />
        {draft === undefined && !entry.note && (
          <button
            onClick={() => setDraft(entry.note)}
            aria-label={`Add a note to ${opp.title}`}
            title="Add note"
            className="rounded p-1 text-[#7b8794] hover:bg-[#f5f7f9] hover:text-[#16324f]"
          >
            <Icon name="note" size={16} />
          </button>
        )}
        <button
          onClick={() => toggleBookmark(opp.id)}
          aria-label={`Stop tracking ${opp.title}`}
          title="Stop tracking"
          data-testid="untrack"
          className="rounded p-1 text-[#7b8794] hover:bg-[#fbf1f1] hover:text-[#a3231f]"
        >
          <Icon name="close" size={16} />
        </button>
      </div>
    </article>
  );
}

export default function PipelinePage() {
  const { tracked, loading, failed } = useTracked();
  // Held here, not in the card: changing stage moves a card to another column,
  // which would discard what was typed.
  const [drafts, setDrafts] = useState<Record<string, string | undefined>>({});

  return (
    <main className="flex-1 px-4 pb-12 pt-6 sm:px-8">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-[#16324f]">Pipeline</h1>
          <p className="mt-1 text-sm text-[#51606f]">
            Every opportunity you track, by capture stage. Star anything in Search or Recompetes to add it.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {tracked.length > 0 && (
            <button
              type="button"
              onClick={() => downloadPipelineCsv(tracked)}
              disabled={loading || failed > 0} // a partly loaded pipeline would export short
              data-testid="download-csv"
              title="Every tracked opportunity with its stage and note"
              className="flex items-center gap-2 rounded-lg border border-[#d7dee6] bg-white px-4 py-2.5 text-sm font-semibold text-[#16324f] hover:border-[#16324f] disabled:opacity-60"
            >
              <Icon name="download" size={16} />
              Download CSV
            </button>
          )}
          <Link
            href="/search"
            className="flex items-center gap-2 rounded-lg bg-[#16324f] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0f2438]"
          >
            <Icon name="search" size={16} />
            Find opportunities
          </Link>
        </div>
      </div>

      {failed > 0 && (
        <p role="alert" data-testid="pipeline-failed" className="mt-4 text-sm text-[#a3231f]">
          {failed} tracked {failed === 1 ? "opportunity" : "opportunities"} couldn&apos;t be loaded. Reload
          the page to try again.
        </p>
      )}

      {(loading || failed > 0) && tracked.length === 0 ? (
        <div className="mt-6 h-64 animate-pulse rounded-lg bg-[#eef2f5]" aria-hidden />
      ) : tracked.length === 0 ? (
        <section className="mt-6 max-w-xl rounded-lg border border-[#d7dee6] bg-white p-6" data-testid="pipeline-empty">
          <h2 className="text-base font-semibold text-[#16324f]">Nothing tracked yet</h2>
          <p className="mt-2 text-sm leading-relaxed text-[#51606f]">
            Star an opportunity and it lands here in Watching. Move it through Qualifying and Pursuing
            as capture work progresses, and record the decision when it is made.
          </p>
          <div className="mt-4 flex gap-3 text-sm">
            <Link href="/search" className="font-semibold text-[#16324f] underline">
              Search solicitations
            </Link>
            <Link href="/recompetes" className="font-semibold text-[#16324f] underline">
              Browse recompetes
            </Link>
          </div>
        </section>
      ) : (
        <div className="-mx-4 mt-6 overflow-x-auto px-4 pb-2 sm:-mx-8 sm:px-8">
          <div className="grid gap-3 lg:min-w-[1040px] lg:grid-cols-[repeat(4,minmax(0,1fr))_minmax(0,0.75fr)]" data-testid="pipeline-board">
            {COLUMNS.map((col) => {
              const items = tracked
                .filter((t) => col.stages.includes(t.entry.stage))
                .sort((a, b) => urgency(a.opp) - urgency(b.opp));
              return (
                <section
                  key={col.id}
                  aria-labelledby={`col-${col.id}`}
                  data-testid={`column-${col.id}`}
                  className="rounded-lg bg-[#eaeff4] p-2.5"
                >
                  <header className="px-1 pb-2.5 pt-1">
                    <h2 id={`col-${col.id}`} className="flex items-baseline justify-between text-sm font-semibold text-[#16324f]">
                      {col.label}
                      <span className="tabular text-xs text-[#51606f]">{items.length}</span>
                    </h2>
                    <p className="text-xs text-[#51606f]">{col.hint}</p>
                  </header>
                  <div className="space-y-2.5">
                    {items.map((item) => (
                      <Card
                        key={item.opp.id}
                        item={item}
                        draft={drafts[item.opp.id]}
                        setDraft={(text) => setDrafts((d) => ({ ...d, [item.opp.id]: text }))}
                      />
                    ))}
                    {items.length === 0 && (
                      <p className="rounded-md border border-dashed border-[#c3cdd7] px-3 py-4 text-center text-xs text-[#51606f]">
                        Nothing here
                      </p>
                    )}
                  </div>
                </section>
              );
            })}
          </div>
        </div>
      )}
    </main>
  );
}
