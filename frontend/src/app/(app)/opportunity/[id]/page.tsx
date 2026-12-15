"use client";

// The analysis workspace — the demo's heart. Split pane: compatibility
// score, cited obligations, spend history, contact, and the assistant on
// the left; the source document on the right (collapsible on desktop,
// toggled on mobile). Every claim links back to the source text.

import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import CompatibilityPanel from "@/components/CompatibilityPanel";
import ObligationsPanel, { type CiteTarget } from "@/components/ObligationsPanel";
import SourcePane from "@/components/SourcePane";
import SpendPanel from "@/components/SpendPanel";
import ContactPanel from "@/components/ContactPanel";
import ChatPanel from "@/components/ChatPanel";
import DocumentUploads from "@/components/DocumentUploads";
import FloatingWindow from "@/components/FloatingWindow";
import BookmarkStar from "@/components/BookmarkStar";
import Icon from "@/components/Icon";
import StageSelect from "@/components/StageSelect";
import { useChat } from "@/hooks/useChat";
import {
  deleteUploadedDocument,
  getAnalysis,
  getContact,
  getOpportunity,
  getSourceDocument,
  getSpend,
  uploadDocuments,
} from "@/lib/api";
import { usePipeline } from "@/lib/bookmarks";
import type {
  Analysis,
  ContactResult,
  OpportunitySummary,
  SourceDocument,
  SpendSummary,
} from "@/lib/types";

/** Star to track; once tracked, the stage is one select away. */
function TrackControl({ id }: { id: string }) {
  const entry = usePipeline().find((e) => e.opportunity_id === id);
  return (
    <div className="flex shrink-0 items-center gap-2">
      {entry && (
        <StageSelect id={id} stage={entry.stage} label="Pipeline stage" testId="workspace-stage" />
      )}
      <BookmarkStar id={id} size="md" />
    </div>
  );
}

export default function OpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);

  const [opp, setOpp] = useState<OpportunitySummary | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [doc, setDoc] = useState<SourceDocument | null>(null);
  const [docMissing, setDocMissing] = useState(false); // no RFP posted yet
  const [docBusy, setDocBusy] = useState<string | null>(null); // upload or removal
  const [docError, setDocError] = useState<string | null>(null);
  const [analysisRun, setAnalysisRun] = useState(0); // +1 when the document changes
  const docChanged = useRef(false);
  const [spend, setSpend] = useState<SpendSummary | null>(null);
  const [contact, setContact] = useState<ContactResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [cite, setCite] = useState<CiteTarget | null>(null);
  const [collapsed, setCollapsed] = useState(false); // desktop right pane
  const [mobilePane, setMobilePane] = useState<"analysis" | "source">("analysis");

  // ONE conversation, two surfaces: the inline panel at the bottom of the
  // analysis column and the floating Anvil window opened from the launcher.
  const chat = useChat(id);
  const [chatOpen, setChatOpen] = useState(false);

  // A cached analysis lands in a couple of seconds. Past that, this is a
  // first-time generation (the backend is reading the whole package, up to
  // ~5 min) — switch to a message that makes the wait look intentional
  // instead of frozen.
  const [firstGeneration, setFirstGeneration] = useState(false);
  useEffect(() => {
    if (analysis || error) return;
    const t = setTimeout(() => setFirstGeneration(true), 4000);
    return () => clearTimeout(t);
  }, [analysis, error, analysisRun]);

  useEffect(() => {
    getOpportunity(id)
      .then(setOpp)
      .catch((e) => setError(e instanceof Error ? e.message : String(e)));
    // An upload can finish before this first load; its document is newer.
    getSourceDocument(id)
      .then((d) => {
        if (!docChanged.current) setDoc(d);
      })
      .catch(() => {
        if (!docChanged.current) setDocMissing(true);
      });
    getSpend(id).then(setSpend).catch(() => {});
    getContact(id).then(setContact).catch(() => {});
  }, [id]);

  useEffect(() => {
    let stale = false; // the document changed while this analysis was loading
    getAnalysis(id)
      .then((a) => {
        if (!stale) setAnalysis(a);
      })
      .catch((e) => {
        if (!stale) setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      stale = true;
    };
  }, [id, analysisRun]);

  async function changeDocument(busy: string, request: Promise<SourceDocument>) {
    setDocBusy(busy);
    setDocError(null);
    try {
      const next = await request;
      docChanged.current = true;
      setDoc(next);
      setDocMissing(false);
      setCite(null);
      setAnalysis(null);
      setError(null);
      setFirstGeneration(false);
      setAnalysisRun((n) => n + 1);
    } catch (e) {
      setDocError(e instanceof Error ? e.message : String(e));
    } finally {
      setDocBusy(null);
    }
  }

  function handleCite(target: CiteTarget) {
    setCite(target);
    setCollapsed(false); // desktop: make sure the evidence is visible
    setMobilePane("source"); // mobile: flip to the document
  }

  const uploads = doc?.uploads ?? [];
  const recompete = opp?.kind === "expiring_award";
  // A recompete has no RFP yet by definition. The backend still builds a
  // one-line document from the award's USAspending description, so docMissing
  // is false in production; only an upload gives it something to read.
  const noRfp = recompete && (docMissing || (doc !== null && uploads.length === 0));
  const pending = (doc?.attachments_expected ?? 0) - (doc?.attachments_accounted ?? 0);

  let uploadPrompt: string | null = null;
  if (noRfp) {
    uploadPrompt =
      "No solicitation yet. If you have the current contract or a draft RFP, upload it to get cited obligations.";
  } else if (docMissing || doc?.sections.length === 0) {
    uploadPrompt =
      "No document on file for this notice. Download its PDFs from SAM.gov, then upload them here.";
  } else if (pending > 0 && uploads.length === 0) {
    // Once files are uploaded we can't tell which attachments they replace.
    uploadPrompt = `${pending} ${pending === 1 ? "attachment has" : "attachments have"} not loaded from SAM.gov. Download the PDFs there, then upload them here.`;
  }

  const documentUploads = opp && (
    <DocumentUploads
      uploads={uploads}
      prompt={uploadPrompt}
      isPrivate={/^imp(_|orted-)/.test(id)} // backend ids, then mock ids
      samUrl={!recompete && /^https?:\/\//i.test(opp.source_url ?? "") ? opp.source_url : null}
      busy={docBusy}
      error={docError}
      onUpload={(files) =>
        void changeDocument(
          `Reading ${files.length} ${files.length === 1 ? "file" : "files"}…`,
          uploadDocuments(id, files)
        )
      }
      onRemove={(u) =>
        void changeDocument(`Removing ${u.filename}…`, deleteUploadedDocument(id, u.id))
      }
    />
  );

  const subLine = opp
    ? [
        opp.agency,
        opp.office,
        opp.solicitation_number ? `Solicitation ${opp.solicitation_number}` : null,
        opp.naics ? `NAICS ${opp.naics}` : null,
        opp.set_aside ? `${opp.set_aside} set-aside` : null,
        opp.close_date
          ? `Closes ${new Date(opp.close_date + "T00:00:00").toLocaleDateString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
            })}`
          : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  return (
    // Fills the viewport under the shell: minus the phone top bar (3.25rem)
    // and tab bar (4rem) below lg; the desktop rail sits beside, not above.
    <main className="flex h-[calc(100dvh-7.25rem)] flex-col bg-[#f5f7f9] lg:h-dvh">
      {/* mobile pane toggle */}
      <div className="flex border-b border-[#d7dee6] bg-white lg:hidden">
        {(["analysis", "source"] as const).map((p) => (
          <button
            key={p}
            onClick={() => setMobilePane(p)}
            className={
              "flex-1 py-2.5 text-center text-xs font-semibold uppercase tracking-widest " +
              (mobilePane === p
                ? "border-b-2 border-[#16324f] text-[#16324f]"
                : "text-[#51606f]")
            }
          >
            {p === "analysis" ? "Analysis" : "Source doc"}
          </button>
        ))}
      </div>

      <div className="flex min-h-0 flex-1">
        {/* LEFT — analysis */}
        <div
          className={
            "min-w-0 overflow-y-auto px-4 pb-8 pt-5 sm:px-6 " +
            (mobilePane === "analysis" ? "block " : "hidden ") +
            "w-full lg:block " +
            (collapsed ? "lg:flex-1" : "lg:w-[52%]")
          }
        >
          <Link
            href="/search"
            className="mb-3 inline-flex items-center gap-1 text-[13px] text-[#16324f] hover:underline"
          >
            <Icon name="back" size={14} />
            Back to search
          </Link>

          {error && (
            <p className="mb-4 border border-[#d7dee6] bg-white p-4 text-sm text-[#a3231f]">
              {error}
            </p>
          )}

          <div className="flex items-start gap-2.5">
            <h1 className="min-w-0 flex-1 text-lg font-semibold leading-snug text-[#16324f]">
              {opp?.title ?? "Loading opportunity…"}
            </h1>
            <TrackControl id={id} />
          </div>
          <p className="mb-4 mt-0.5 text-xs text-[#51606f]">{subLine}</p>

          {documentUploads}

          <div className="space-y-4">
            {analysis ? (
              <>
                <CompatibilityPanel analysis={analysis} onCite={handleCite} />
                {analysis.obligations.length > 0 ? (
                  <ObligationsPanel obligations={analysis.obligations} onCite={handleCite} />
                ) : (
                  <div
                    className="border border-[#d7dee6] bg-white p-4 sm:p-5"
                    data-testid="no-solicitation"
                  >
                    <h3 className="mb-2 text-xs font-semibold uppercase tracking-widest text-[#51606f]">
                      Obligations
                    </h3>
                    {recompete && uploads.length === 0 ? (
                      <p className="text-sm leading-relaxed text-[#51606f]">
                        No solicitation has been posted for this recompete yet, so there is nothing
                        to extract or cite. Fit above is scored from the current award&apos;s scope
                        and its USAspending record.{" "}
                        {opp?.months_to_expiry !== null && opp?.months_to_expiry !== undefined && (
                          <>
                            Expect an RFP roughly{" "}
                            <b className="text-[#16324f]">
                              {Math.max(opp.months_to_expiry - 6, 0)}–{opp.months_to_expiry} months
                            </b>{" "}
                            from now — shape it before then.
                          </>
                        )}
                      </p>
                    ) : (
                      <p className="text-sm leading-relaxed text-[#51606f]">
                        No obligations were found in this document.
                      </p>
                    )}
                  </div>
                )}
              </>
            ) : (
              !error && (
                <div className="border border-[#d7dee6] bg-white p-5" data-testid="analysis-loading">
                  <div className="flex items-center gap-3">
                    <div className="h-[64px] w-[64px] animate-pulse rounded-full bg-[#eef2f6]" />
                    <div className="flex-1 space-y-2">
                      <div className="h-3 w-2/3 animate-pulse bg-[#eef2f6]" />
                      <div className="h-3 w-1/2 animate-pulse bg-[#eef2f6]" />
                    </div>
                  </div>
                  {firstGeneration ? (
                    <p className="mt-3 text-xs leading-relaxed text-[#51606f]" data-testid="first-generation">
                      <b className="text-[#16324f]">
                        Reading the full solicitation package — this happens once per opportunity.
                      </b>{" "}
                      Every obligation is extracted and its quote verified against the source
                      before anything is shown. Large packages can take a few minutes; the result
                      is cached for everyone afterward.
                    </p>
                  ) : (
                    <p className="mt-3 text-xs text-[#51606f]">
                      Scoring against your lifecycle plan and extracting cited obligations…
                    </p>
                  )}
                </div>
              )
            )}

            {spend && <SpendPanel spend={spend} />}
            {contact && <ContactPanel contact={contact} />}
            <ChatPanel chat={chat} onCite={handleCite} />
          </div>
        </div>

        {/* RIGHT — source document */}
        <div
          className={
            "min-h-0 min-w-0 flex-1 " +
            (mobilePane === "source" ? "flex " : "hidden ") +
            (collapsed ? "lg:flex lg:flex-none" : "lg:flex")
          }
        >
          <SourcePane
            doc={doc}
            unavailable={noRfp}
            missing={docMissing}
            uploads={documentUploads}
            cite={cite}
            collapsed={collapsed}
            onToggle={() => setCollapsed(!collapsed)}
          />
        </div>
      </div>

      {/* Anvil launcher — bottom-left, in its own strip so it never sits on
          top of an obligation; always reachable without scrolling. Hidden
          while the window is open. */}
      <div className="flex h-[68px] shrink-0 items-center gap-3 border-t border-[#d7dee6] bg-white px-4 sm:px-6">
        {chatOpen ? (
          <span className="text-sm text-[#51606f]">Anvil is open — drag its window anywhere.</span>
        ) : (
          <>
            <button
              onClick={() => setChatOpen(true)}
              data-testid="anvil-launcher"
              aria-label="Open Anvil AI chat"
              className="flex items-center gap-2 rounded-full bg-[#16324f] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0f2438]"
            >
              <Icon name="chat" size={18} />
              Ask Anvil
            </button>
            <span className="hidden text-sm text-[#51606f] sm:inline">
              Questions about this solicitation, answered with citations.
            </span>
          </>
        )}
      </div>

      {chatOpen && (
        <FloatingWindow title="Anvil AI" onClose={() => setChatOpen(false)}>
          <ChatPanel
            chat={chat}
            frameless
            autoFocus
            onCite={(t) => {
              // Citations from the floating window drive the same source-pane
              // highlight; keep the window open so the user can keep asking.
              handleCite(t);
            }}
          />
        </FloatingWindow>
      )}
    </main>
  );
}
