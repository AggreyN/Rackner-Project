"use client";

// The pipeline stage picker (board cards and the workspace header). A native
// <select> for keyboard and screen-reader behaviour, drawn in the palette
// instead of the browser's default chrome.

import { updateEntry } from "@/lib/bookmarks";
import type { PipelineStage } from "@/lib/types";
import { PIPELINE_STAGES } from "@/lib/types";
import Icon from "./Icon";

export default function StageSelect({
  id,
  stage,
  label,
  testId,
  className = "",
}: {
  id: string;
  stage: PipelineStage;
  label: string;
  testId: string;
  className?: string;
}) {
  const selectId = `stage-${testId}-${id}`;
  return (
    <span className={`relative inline-flex ${className}`}>
      <label htmlFor={selectId} className="sr-only">
        {label}
      </label>
      <select
        id={selectId}
        value={stage}
        onChange={(e) => updateEntry(id, { stage: e.target.value as PipelineStage })}
        data-testid={testId}
        className="w-full cursor-pointer appearance-none rounded-md border border-[#d7dee6] bg-white py-1.5 pl-2.5 pr-7 text-sm font-medium text-[#16324f] hover:border-[#16324f]"
      >
        {PIPELINE_STAGES.map((s) => (
          <option key={s.key} value={s.key}>
            {s.label}
          </option>
        ))}
      </select>
      <Icon
        name="down"
        size={14}
        className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-[#51606f]"
      />
    </span>
  );
}
