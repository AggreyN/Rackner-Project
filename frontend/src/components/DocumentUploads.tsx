"use client";

// Add PDFs downloaded by hand from SAM.gov to a notice we already have. The
// page renders this in both panes, so busy and error state live there.

import { useRef } from "react";
import type { UploadedDocument } from "@/lib/types";
import Icon from "./Icon";

interface Props {
  uploads: UploadedDocument[];
  /** Why files are needed; null when the document is complete. Set, it makes
   *  Upload the primary button. */
  prompt: string | null;
  /** Imported opportunities are visible only to the person who imported them. */
  isPrivate: boolean;
  samUrl: string | null;
  /** What is in progress, e.g. "Reading 2 files…". */
  busy: string | null;
  error: string | null;
  onUpload: (files: File[]) => void;
  onRemove: (upload: UploadedDocument) => void;
}

export default function DocumentUploads({
  uploads,
  prompt,
  isPrivate,
  samUrl,
  busy,
  error,
  onUpload,
  onRemove,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);

  return (
    <section
      aria-label="Uploaded documents"
      data-testid="document-uploads"
      className="mb-4 border border-[#d7dee6] bg-white p-4 text-sm"
    >
      {prompt && <p className="mb-3 leading-relaxed text-[#16324f]">{prompt}</p>}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={busy !== null}
          data-testid="upload-documents"
          className={
            "flex items-center gap-2 rounded-lg border px-4 py-2.5 font-semibold disabled:opacity-60 " +
            (prompt
              ? "border-[#16324f] bg-[#16324f] text-white hover:bg-[#0f2438]"
              : "border-[#d7dee6] bg-white text-[#16324f] hover:border-[#16324f]")
          }
        >
          <Icon name="upload" size={16} />
          <span aria-live="polite">{busy ?? "Upload documents"}</span>
        </button>
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length > 0) onUpload(files);
            e.target.value = ""; // allow picking the same file again
          }}
        />
        {samUrl && (
          <a
            href={samUrl}
            target="_blank"
            rel="noopener"
            className="text-[#16324f] underline underline-offset-2 hover:text-[#0f2438]"
          >
            View on SAM.gov
          </a>
        )}
      </div>
      <p className="mt-2 text-xs text-[#51606f]">
        {isPrivate
          ? "PDF only. Only you can see this opportunity and the files you add to it."
          : "PDF only. Uploads are visible to everyone at Rackner."}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-[#a3231f]">
          {error}
        </p>
      )}
      {uploads.length > 0 && (
        <ul className="mt-3 max-h-48 divide-y divide-[#eef2f5] overflow-y-auto border-t border-[#d7dee6]">
          {uploads.map((u) => (
            <li key={u.id} data-testid="uploaded-document" className="flex items-center gap-2 py-2">
              <Icon name="file" size={16} className="shrink-0 text-[#51606f]" />
              <span className="min-w-0 truncate text-[#16324f]" title={u.filename}>
                {u.filename}
              </span>
              <span className="tabular ml-auto shrink-0 text-xs text-[#51606f]">
                {new Date(u.uploaded_at).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                  year: "numeric",
                })}
              </span>
              {u.mine && (
                <button
                  type="button"
                  onClick={() => onRemove(u)}
                  disabled={busy !== null}
                  aria-label={`Remove ${u.filename}`}
                  className="shrink-0 rounded border border-[#e4c7c6] bg-white px-2 py-1 text-xs font-medium text-[#a3231f] hover:bg-[#fbf1f1] disabled:opacity-60"
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
