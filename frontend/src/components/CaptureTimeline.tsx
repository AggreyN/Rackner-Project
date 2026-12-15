"use client";

// The Overview's signature: the next 18 months on one axis. Tracked
// deadlines cluster at the left edge (they are days away); recompetes drift
// toward the shaded 12–18 month capture window, the moment capture work can
// still shape a requirement. Every mark is a link into its opportunity.

import { useLayoutEffect, useRef, useState } from "react";
import Link from "next/link";
import { RECOMPETE_WINDOW } from "@/lib/types";

const HORIZON = 18; // months on the axis
const DAYS_PER_MONTH = 30.44;
// Deadlines live in days, recompetes in months. A linear 18-month axis
// stacks every deadline of the next month into one smudge, so the first
// 30 days get a fifth of the width (marked by its own tick) and months
// 1–18 share the rest linearly.
const NEAR = 0.2;

/** Months from today -> fraction of the plot width. */
function pos(months: number): number {
  const m = Math.max(0, Math.min(months, HORIZON));
  return m <= 1 ? m * NEAR : NEAR + ((m - 1) / (HORIZON - 1)) * (1 - NEAR);
}

export interface TimelineMark {
  id: string;
  label: string; // full title, for the accessible name
  short: string; // what fits on the axis
  tiny: string; // fallback when even `short` has no room
  months: number; // distance from today
  detail: string; // "9 days", "13 mo"
  priority: number; // lower claims a label row first
  strong: boolean; // navy (deadline / inside the window) vs muted
  filled: boolean;
}

/** "Managed Cybersecurity & SOC Support Services" -> "Managed Cybersecurity". */
function shortLabel(title: string, max = 24): string {
  const base = title
    .replace(/\s*\(expiring\)\s*$/i, "")
    .split(/\s+(?:&|—|-)\s+|\s*\(|:/)[0]
    .trim();
  if (base.length <= max) return base;
  let out = "";
  for (const word of base.split(" ")) {
    if (`${out} ${word}`.trim().length > max) break;
    out = `${out} ${word}`.trim();
  }
  return out || `${base.slice(0, max - 1)}…`;
}

export function deadlineMark(id: string, title: string, days: number): TimelineMark {
  return {
    id,
    label: title,
    short: shortLabel(title),
    tiny: shortLabel(title, 14),
    months: days / DAYS_PER_MONTH,
    detail: `${days} day${days === 1 ? "" : "s"}`,
    priority: 1 + days / 1000, // soonest first
    strong: true,
    filled: true,
  };
}

export function recompeteMark(id: string, title: string, months: number, tracked: boolean): TimelineMark {
  // The yellow band already says "in the window"; colour only separates
  // what is in it (navy) from what is not (muted).
  const inWindow = months >= RECOMPETE_WINDOW.from && months <= RECOMPETE_WINDOW.to;
  return {
    id,
    label: title.replace(/\s*\(expiring\)\s*$/i, ""),
    short: shortLabel(title),
    tiny: shortLabel(title, 14),
    months,
    detail: `${months} mo`,
    priority: inWindow ? 0 : 2,
    strong: inWindow,
    filled: tracked,
  };
}

const NAVY = "#16324f";
const MUTED = "#7b8794";
const CHAR_PX = 7; // ~13px Geist average advance
const GAP_PX = 22; // between labels in one row
const DOT_GAP = 18; // centre-to-centre; closer dots are nudged apart
const ROWS = 4; // label rows per lane: two above the line, two below
const ROW_PX = 17;

/** Dots keep their true position unless they would overlap, then nudge right
 *  just enough to stay separate. Labels are placed by priority (marks inside
 *  the capture window first, then deadlines, then the rest) into the first
 *  of two rows with room; a mark with no room keeps its dot, still named for
 *  assistive tech and on hover. */
function layout(marks: TimelineMark[], width: number) {
  const byTime = [...marks].sort((a, b) => a.months - b.months);
  const xs = new Map<string, number>();
  let prev = -Infinity;
  for (const m of byTime) {
    const x = Math.min(Math.max(pos(m.months) * width, prev + DOT_GAP), width);
    xs.set(m.id, x);
    prev = x;
  }

  const rows: Array<Array<[number, number]>> = Array.from({ length: ROWS }, () => []);
  const labels = new Map<string, { row: number; flip: boolean; text: string; detail: boolean }>();
  for (const m of [...marks].sort((a, b) => a.priority - b.priority || a.months - b.months)) {
    const x = xs.get(m.id)!;
    let placed = { row: -1, flip: false, text: m.short, detail: true };
    // Longest form first; a label that fits nowhere inside the plot is
    // dropped, never pushed outside it.
    for (const [text, detail] of [
      [m.short, true],
      [m.tiny, true],
      [m.tiny, false],
    ] as const) {
      const w = (text.length + (detail ? m.detail.length + 3 : 0)) * CHAR_PX;
      const flip = x + w > width; // near the right edge, label sits left of the dot
      const start = flip ? x - w : x;
      const end = start + w;
      if (start < 0) continue;
      const row = rows.findIndex((taken) =>
        taken.every(([s, e]) => end + GAP_PX <= s || start >= e + GAP_PX)
      );
      if (row < 0) continue;
      rows[row].push([start, end]);
      placed = { row, flip, text, detail };
      break;
    }
    labels.set(m.id, placed);
  }
  return byTime.map((m) => ({ mark: m, x: xs.get(m.id)!, ...labels.get(m.id)! }));
}

function Lane({
  name,
  marks,
  width,
  empty,
}: {
  name: string;
  marks: TimelineMark[];
  width: number;
  empty: string;
}) {
  const placed = layout(
    marks.filter((m) => m.months <= HORIZON),
    width
  );
  return (
    <div className="relative flex h-[112px] items-center">
      <span className="w-20 shrink-0 text-xs font-medium text-[#51606f] sm:w-24">{name}</span>
      <div className="relative h-full flex-1">
        <div className="absolute inset-x-0 top-1/2 border-t border-[#dfe5eb]" />
        {placed.length === 0 && (
          <span className="absolute left-3 top-1/2 -translate-y-[calc(100%+6px)] text-xs text-[#51606f]">
            {empty}
          </span>
        )}
        {placed.map(({ mark, x, row, flip, text, detail }) => {
          const colour = mark.strong ? NAVY : MUTED;
          return (
            <Link
              key={mark.id}
              href={`/opportunity/${mark.id}`}
              aria-label={`${mark.label}, ${mark.detail}`}
              title={`${mark.label} · ${mark.detail}`}
              data-testid="timeline-mark"
              className="group absolute top-1/2 -translate-x-1/2 -translate-y-1/2 p-1.5"
              style={{ left: x }}
            >
              <span
                className="block h-3 w-3 rounded-full transition-transform group-hover:scale-125"
                style={{ background: mark.filled ? colour : "#fff", boxShadow: `0 0 0 2px ${colour}` }}
              />
              {row >= 0 && (
                <span
                  className={
                    "absolute whitespace-nowrap text-[13px] group-hover:underline " +
                    (mark.strong ? "font-medium text-[#16324f] " : "text-[#51606f] ") +
                    (flip ? "right-1" : "left-1")
                  }
                  // rows 0/2 sit above the line, 1/3 below; 2/3 one step further out
                  style={
                    row % 2 === 0
                      ? { bottom: `calc(100% + ${(row >> 1) * ROW_PX}px)` }
                      : { top: `calc(100% + ${(row >> 1) * ROW_PX}px)` }
                  }
                  aria-hidden
                >
                  {text}
                  {detail && <span className="tabular font-normal text-[#51606f]"> · {mark.detail}</span>}
                </span>
              )}
            </Link>
          );
        })}
      </div>
    </div>
  );
}

function monthTicks(): Array<{ at: number; label: string }> {
  const now = new Date();
  return [0, 1, 3, 6, 9, 12, 15, 18].map((m) => {
    const d = new Date(now.getFullYear(), now.getMonth() + m, 1);
    const month = d.toLocaleDateString("en-US", { month: "short" });
    return {
      at: pos(m),
      label:
        m === 0
          ? "Today"
          : m === 1
            ? "30 days"
            : d.getMonth() === 0 || m === 3
              ? `${month} '${String(d.getFullYear()).slice(2)}`
              : month,
    };
  });
}

/** Drop ticks that would collide on narrow plots (Today always stays). */
function visibleTicks(width: number) {
  let last = -Infinity;
  return monthTicks().filter((t, i) => {
    const x = t.at * width;
    if (i > 0 && (x - last < 56 || (t.at < 1 && width - x < 40))) return false;
    last = x;
    return true;
  });
}

export default function CaptureTimeline({
  deadlines,
  recompetes,
  loading,
}: {
  deadlines: TimelineMark[];
  recompetes: TimelineMark[];
  loading: boolean;
}) {
  const plotRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const el = plotRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const beyond = recompetes.filter((m) => m.months > HORIZON).length;
  const bandLeft = pos(RECOMPETE_WINDOW.from) * 100;
  const bandWidth = (pos(RECOMPETE_WINDOW.to) - pos(RECOMPETE_WINDOW.from)) * 100;

  return (
    <section
      aria-labelledby="timeline-heading"
      data-testid="capture-timeline"
      className="rounded-lg border border-[#d7dee6] bg-white px-5 pb-4 pt-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <h2 id="timeline-heading" className="text-base font-semibold text-[#16324f]">
          Next 18 months
        </h2>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#51606f]">
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-[#16324f]" /> Deadline you track
          </span>
          <span className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full border-2 border-[#16324f] bg-white" /> Contract
            expiry (grey outside the window, filled = tracked)
          </span>
          {beyond > 0 && (
            <Link href="/recompetes" className="text-[#16324f] underline">
              +{beyond} beyond 18 mo
            </Link>
          )}
        </div>
      </div>

      <div className="mt-2">
        <div className="relative pb-6">
          {/* plot area: everything right of the lane names */}
          <div ref={plotRef} className="pointer-events-none absolute inset-y-0 left-20 right-0 sm:left-24">
            <div
              className="absolute bottom-6 top-0 bg-[#fff8dc]"
              style={{ left: `${bandLeft}%`, width: `${bandWidth}%` }}
              data-testid="capture-window-band"
            >
              <span className="absolute right-2 top-1 whitespace-nowrap text-xs font-semibold text-[#7a5a00]">
                {(bandWidth / 100) * width < 170 ? "" : "Capture window · "}
                {RECOMPETE_WINDOW.from}–{RECOMPETE_WINDOW.to} mo
              </span>
            </div>
            <div className="absolute bottom-6 top-0 border-l-2 border-[#16324f]" />
            {/* where the 30-day zoom ends and the month scale begins: a tick
                on the axis, not a full-height rule through the labels */}
            <div
              className="absolute bottom-5 h-2 border-l border-[#9aa7b4]"
              style={{ left: `${NEAR * 100}%` }}
            />
            {visibleTicks(width).map((t) => (
              <span
                key={t.label + t.at}
                className={
                  "tabular absolute bottom-0 text-xs " +
                  (t.at === 0 ? "font-semibold text-[#16324f]" : "-translate-x-1/2 text-[#51606f]") +
                  (t.at === 1 ? " -translate-x-full" : "")
                }
                style={{ left: `${t.at * 100}%` }}
              >
                {t.label}
              </span>
            ))}
          </div>

          <div className="relative pt-5">
            {loading ? (
              <div className="flex h-[224px] items-center pl-20 text-sm text-[#51606f] sm:pl-24">
                Loading your timeline…
              </div>
            ) : (
              <>
                <Lane
                  name="Deadlines"
                  marks={deadlines}
                  width={width}
                  empty="Star an opportunity to track its deadline here"
                />
                <Lane
                  name="Recompetes"
                  marks={recompetes}
                  width={width}
                  empty="No tracked awards expire in this window"
                />
              </>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
