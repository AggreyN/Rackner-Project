import type { Tracked } from "@/hooks/useTracked";
import { PIPELINE_STAGES } from "@/lib/types";

type Value = string | number | null | undefined;

const COLUMNS: Array<[string, (t: Tracked) => Value]> = [
  // Salesforce rejects opportunity names over 120 characters.
  ["Opportunity Name", ({ opp }) => opp.title.replace(/\s*\(expiring\)\s*$/i, "").slice(0, 120)],
  ["Agency", ({ opp }) => opp.agency],
  ["Office", ({ opp }) => opp.office],
  ["Stage", ({ entry }) => PIPELINE_STAGES.find((s) => s.key === entry.stage)?.label ?? entry.stage],
  ["Type", ({ opp }) => (opp.kind === "expiring_award" ? "Recompete" : "Notice")],
  ["Response Deadline", ({ opp }) => opp.close_date],
  ["Current Contract Ends", ({ opp }) => opp.expiry_date],
  ["Estimated Value", ({ opp }) => opp.est_value],
  ["Current Award Value", ({ opp }) => opp.current_award_value],
  ["Fit Score", ({ opp }) => opp.fit_score],
  [
    "Fit Basis",
    ({ opp }) => opp.fit_source && (opp.fit_source === "analysis" ? "Full analysis" : "Estimate"),
  ],
  ["Solicitation Number", ({ opp }) => opp.solicitation_number],
  ["NAICS", ({ opp }) => opp.naics],
  ["Set-Aside", ({ opp }) => opp.set_aside],
  ["Incumbent", ({ opp }) => opp.incumbent],
  ["Contract Vehicle", ({ opp }) => opp.vehicle_name ?? opp.vehicle_piid],
  ["Note", ({ entry }) => entry.note],
  ["Source Link", ({ opp }) => opp.source_url],
  ["FDI Link", ({ opp }) => `${window.location.origin}/opportunity/${encodeURIComponent(opp.id)}`],
  ["FDI ID", ({ opp }) => opp.id],
];

function cell(value: Value): string {
  if (value == null) return "";
  if (typeof value === "number") return String(value);
  // Excel runs text starting with these as a formula; notices and notes are
  // free text from outside, so a leading apostrophe keeps them as text.
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function downloadPipelineCsv(tracked: Tracked[]): void {
  const rows = [
    COLUMNS.map(([header]) => cell(header)),
    ...tracked.map((t) => COLUMNS.map(([, get]) => cell(get(t)))),
  ];
  // The byte-order mark makes Excel read dashes and accents as UTF-8.
  const csv = "﻿" + rows.map((r) => r.join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `fdi-pipeline-${new Date().toLocaleDateString("en-CA")}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}
