"use client";

// Search — SAM.gov notices plus the recompete radar. The timing filter can
// switch the whole view to EXPIRING AWARDS from USAspending — contracts
// ending in 12–18 months, which is when capture work actually starts.
//
// Navigation model: the URL is the source of truth for what's showing.
// A search is `/search?q=cyber` (+ `&timing=…`), a real browser-history
// entry — so Back from an opportunity returns to the RESULTS, and results
// pages are shareable/refreshable. The re-fetch on Back is free: the backend
// serves searches from its imported SAM extract / cache.

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Icon from "@/components/Icon";
import OpportunityCard from "@/components/OpportunityCard";
import TimingFilter from "@/components/TimingFilter";
import ImportPdf from "@/components/ImportPdf";
import { useProfile } from "@/hooks/useProfile";
import { getSuggested, searchOpportunities } from "@/lib/api";
import type { OpportunitySummary, SearchFilters, TimingPreset } from "@/lib/types";
import { TIMING_PRESETS } from "@/lib/types";

function presetFromUrl(raw: string | null): TimingPreset {
  return TIMING_PRESETS.some((p) => p.key === raw) ? (raw as TimingPreset) : "all";
}

function filtersFor(preset: TimingPreset): SearchFilters {
  return TIMING_PRESETS.find((p) => p.key === preset)?.filters ?? {};
}

// useSearchParams requires a Suspense boundary on a prerendered route; the
// fallback matches the page background so there is no flash.
export default function SearchPage() {
  return (
    <Suspense fallback={<main className="min-h-dvh bg-[#f5f7f9]" />}>
      <SearchInner />
    </Suspense>
  );
}

function SearchInner() {
  const { profile } = useProfile();
  const router = useRouter();
  const searchParams = useSearchParams();

  // URL-derived view state. `q` present (even empty) means search mode.
  const urlQuery = searchParams.get("q");
  const preset = presetFromUrl(searchParams.get("timing"));
  const searchMode = urlQuery !== null || preset !== "all";

  const [query, setQuery] = useState(urlQuery ?? ""); // input box text

  // Keep the input box in sync with the URL (Back/Forward, a new search)
  // without a cascading effect — React's sanctioned adjust-during-render.
  const [prevUrlQuery, setPrevUrlQuery] = useState(urlQuery);
  if (urlQuery !== prevUrlQuery) {
    setPrevUrlQuery(urlQuery);
    setQuery(urlQuery ?? "");
  }

  const [results, setResults] = useState<OpportunitySummary[]>([]);
  const [suggested, setSuggested] = useState<OpportunitySummary[] | null>(null);
  const [suggestedError, setSuggestedError] = useState(false);
  const [busy, setBusy] = useState(false);
  // Which "urlQuery|preset" the results on screen belong to. `busy` alone
  // races the URL: the router commits new params a beat before the effect
  // flips busy=true, so tests (and users) could see data-busy="false" over
  // the PREVIOUS results. Derived `settled` closes that window.
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSuggested = useCallback(() => {
    // A failed fetch and a successful-but-empty feed are different states —
    // collapsing both into [] showed a false "check the backend" banner on
    // every cold cache.
    setSuggestedError(false);
    getSuggested({})
      .then(setSuggested)
      .catch(() => {
        setSuggestedError(true);
        setSuggested([]);
      });
  }, []);

  // Re-rank suggestions when the lifecycle plan changes (Settings).
  const hasPlan = !!profile?.lifecycle;

  // The URL drives what's on screen. Runs on first load, on every search
  // submit (router.push), and on Back/Forward — which is exactly what makes
  // history navigation land on the right view.
  useEffect(() => {
    // The loading flags must flip synchronously with the fetch they describe —
    // deferring them would let the previous result render as if it were
    // current. Intentional, so the cascading-render rule is suppressed here.
    /* eslint-disable react-hooks/set-state-in-effect */
    if (!searchMode) {
      loadSuggested();
      return;
    }
    let cancelled = false;
    setError(null);
    setBusy(true);
    /* eslint-enable react-hooks/set-state-in-effect */
    const key = `${urlQuery ?? ""}|${preset}`;
    searchOpportunities(urlQuery ?? "", filtersFor(preset))
      .then((rows) => {
        if (!cancelled) setResults(rows);
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setResults([]);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
          setLoadedKey(key);
        }
      });
    return () => {
      cancelled = true;
      setBusy(false); // leaving search mid-flight must not wedge the button
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlQuery, preset, loadSuggested, hasPlan]);

  /** Push the view into the URL — a history entry the Back button can return to. */
  function navigate(q: string | null, nextPreset: TimingPreset) {
    const params = new URLSearchParams();
    if (q !== null) params.set("q", q);
    if (nextPreset !== "all") params.set("timing", nextPreset);
    const qs = params.toString();
    router.push(qs ? `/search?${qs}` : "/search");
  }

  // Changing the timing filter re-runs whichever view is showing, so the
  // window applies to search results and suggestions alike.
  function handlePreset(next: TimingPreset, _nextFilters: SearchFilters) {
    if (searchMode || next !== "all") {
      navigate(urlQuery ?? query, next);
    } else {
      navigate(null, "all");
    }
  }

  const showingSearch = searchMode;
  // Settled = not fetching AND the results on screen match the current URL.
  // The instant params change this flips false — the same commit that first
  // reflects the new URL — so data-busy never lies to a fast observer.
  const settled = !busy && loadedKey === `${urlQuery ?? ""}|${preset}`;

  return (
    <main className="flex-1 bg-[#f5f7f9]">
      <div className="max-w-5xl px-4 pb-16 pt-6 sm:px-8">
        <h1 className="text-2xl font-semibold text-[#16324f]">Find your next opportunity</h1>
        <p className="mt-0.5 text-sm text-[#51606f]">
          Search SAM.gov solicitations, or work backwards from contracts about to expire.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate(query, preset);
          }}
          className="mt-4 flex flex-col gap-2.5 sm:flex-row"
        >
          <label className="flex flex-1 items-center gap-2.5 rounded-lg border border-[#d7dee6] bg-white px-4 py-3 focus-within:border-[#16324f] focus-within:shadow-[0_0_0_3px_#e3e9f0]">
            <Icon name="search" className="shrink-0 text-[#51606f]" />
            <span className="sr-only">Search opportunities</span>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by keyword, agency, NAICS, set-aside, or incumbent…"
              className="w-full text-[15px] focus:outline-none"
            />
          </label>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-[#16324f] px-6 py-3 text-sm font-semibold text-white hover:bg-[#0f2438] disabled:opacity-60"
          >
            {busy ? "Searching…" : "Search"}
          </button>
          <ImportPdf />
        </form>

        <TimingFilter active={preset} onChange={handlePreset} />

        {error && <p className="mt-4 text-sm text-[#a3231f]">{error}</p>}

        {showingSearch ? (
          <section className="mt-8" data-testid="results" data-busy={!settled}>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-[#16324f]">
                {!settled
                  ? "Searching…"
                  : `Showing ${results.length} result${results.length === 1 ? "" : "s"}${
                      (urlQuery ?? "").trim() ? ` for “${(urlQuery ?? "").trim()}”` : ""
                    }`}
              </h2>
              <button
                onClick={() => {
                  setResults([]);
                  setSuggested(null);
                  // loadedKey must not describe results we just threw away —
                  // re-searching the same query would briefly render "settled"
                  // over the cleared state.
                  setLoadedKey(null);
                  navigate(null, "all");
                }}
                className="shrink-0 text-xs text-[#16324f] underline underline-offset-2 hover:text-[#0f2438]"
              >
                Clear
              </button>
            </div>
            {!profile?.lifecycle && settled && results.length > 0 && (
              <p className="mb-3 text-xs text-[#51606f]" data-testid="neutral-note">
                Neutral results — no lifecycle plan on file, so nothing is scored or ranked by
                fit.
              </p>
            )}
            {/* Stale results must not linger under a new filter — swap to
                skeletons so what's on screen always matches the active window. */}
            {!settled ? (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2" aria-hidden>
                {[0, 1].map((i) => (
                  <div key={i} className="h-36 animate-pulse border border-[#d7dee6] bg-white" />
                ))}
              </div>
            ) : results.length === 0 ? (
              <p className="border border-[#d7dee6] bg-white p-6 text-sm text-[#51606f]">
                Nothing matched this window. Try widening the timing filter or using broader
                keywords.
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {results.map((o) => (
                  <OpportunityCard key={o.id} opp={o} />
                ))}
              </div>
            )}
          </section>
        ) : (
          <section className="mt-8">
            <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
              <h2 className="text-base font-semibold text-[#16324f]">Suggested matches</h2>
              <span className="text-xs text-[#51606f]">
                {profile?.lifecycle
                  ? "Ranked against your Opportunity Lifecycle plan"
                  : "Add your lifecycle plan to rank these by fit"}
              </span>
            </div>
            {suggested === null ? (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2" aria-hidden>
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-36 animate-pulse border border-[#d7dee6] bg-white" />
                ))}
              </div>
            ) : suggested.length === 0 ? (
              <p className="border border-[#d7dee6] bg-white p-6 text-sm text-[#51606f]">
                {suggestedError
                  ? "Couldn't load suggestions. Check the backend connection and retry."
                  : "No suggestions yet — the SAM.gov feed refreshes daily. Try a search above, or add your lifecycle plan to get matches ranked by fit."}
              </p>
            ) : (
              <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {suggested.map((o) => (
                  <OpportunityCard key={o.id} opp={o} />
                ))}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
