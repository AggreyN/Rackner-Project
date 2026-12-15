"use client";

// Saved opportunities = the user's capture pipeline. Starring adds an
// opportunity at stage "watching"; the pipeline board moves it toward a bid
// decision and keeps a note. One list, per user: localStorage keyed by the
// signed-in email is the synchronous read model (a star or stage change
// reacts instantly, and switching accounts switches lists), and it is the
// whole story in mock/offline mode.
//
// With a backend the list lives on the SERVER and follows the user:
//   GET    /pipeline                   → PipelineEntry[]
//   PATCH  /pipeline/{id}              → stage / note (saves if needed)
//   PUT    /profile/bookmarks/{id}     → save   (the star)
//   DELETE /profile/bookmarks/{id}     → unsave
// Writes go local-first then to the server, and revert if the server refuses.

import { useSyncExternalStore } from "react";
import { getEmail } from "./auth";
import {
  HAS_BACKEND,
  getPipeline,
  removeBookmark,
  saveBookmark,
  updatePipeline,
} from "./api";
import type { PipelineEntry, PipelineStage } from "./types";

const EVENT = "fdi-bookmarks-changed";

function storageKey(): string | null {
  const email = getEmail();
  return email ? `fdi_bookmarks::${email}` : null;
}

function fresh(id: string): PipelineEntry {
  return { opportunity_id: id, stage: "watching", note: "", updated_at: new Date().toISOString() };
}

function read(): PipelineEntry[] {
  const key = storageKey();
  if (!key) return [];
  try {
    const raw = localStorage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    if (!Array.isArray(parsed)) return [];
    // Older builds stored bare ids; they become watching entries.
    return parsed.flatMap((x): PipelineEntry[] =>
      typeof x === "string"
        ? [{ ...fresh(x), updated_at: null }]
        : x && typeof x === "object" && typeof x.opportunity_id === "string"
          ? [x as PipelineEntry]
          : []
    );
  } catch {
    return [];
  }
}

function write(entries: PipelineEntry[]): void {
  const key = storageKey();
  if (!key) return;
  localStorage.setItem(key, JSON.stringify(entries));
  window.dispatchEvent(new Event(EVENT));
}

export function toggleBookmark(id: string): void {
  const before = read();
  const had = before.some((e) => e.opportunity_id === id);
  write(had ? before.filter((e) => e.opportunity_id !== id) : [...before, fresh(id)]);
  if (!HAS_BACKEND) return;
  (had ? removeBookmark(id) : saveBookmark(id)).catch(() => write(before));
}

/** Change stage and/or note. Tracking an unsaved opportunity saves it. */
export function updateEntry(id: string, patch: { stage?: PipelineStage; note?: string }): void {
  const before = read();
  const current = before.find((e) => e.opportunity_id === id) ?? fresh(id);
  const next = { ...current, ...patch, updated_at: new Date().toISOString() };
  write([...before.filter((e) => e.opportunity_id !== id), next]);
  if (!HAS_BACKEND) return;
  updatePipeline(id, patch).catch(() => write(before));
}

// --- server hydration -------------------------------------------------------

// Keyed by account, so signing in as someone else re-pulls THEIR list rather
// than reusing the first user's promise. (Keyed here rather than hooked into
// clearSession to avoid an auth -> bookmarks -> api -> auth import cycle.)
let hydratedFor: string | null = null;
let hydrating: Promise<void> | null = null;

/** Pull the signed-in user's pipeline from the server once per account.
 *  Union, not replace: saves made in this browser before the server knew
 *  about them are kept and pushed up, so nothing a user starred disappears.
 *  For entries on both sides the server's stage and note win. */
export function hydrateBookmarks(): Promise<void> {
  const key = storageKey();
  if (!HAS_BACKEND || !key) return Promise.resolve();
  if (hydrating && hydratedFor === key) return hydrating;
  hydratedFor = key;
  hydrating = (async () => {
    try {
      const server = await getPipeline();
      const serverIds = new Set(server.map((e) => e.opportunity_id));
      const localOnly = read().filter((e) => !serverIds.has(e.opportunity_id));
      write([...server, ...localOnly]);
      await Promise.allSettled(
        localOnly.map((e) =>
          e.stage === "watching" && !e.note
            ? saveBookmark(e.opportunity_id)
            : updatePipeline(e.opportunity_id, { stage: e.stage, note: e.note })
        )
      );
    } catch {
      // Offline or a dead session: localStorage keeps working on its own.
    }
  })();
  return hydrating;
}

export function isBookmarked(id: string): boolean {
  return read().some((e) => e.opportunity_id === id);
}

// --- reactive subscription (shared across every component) ------------------

function subscribe(onChange: () => void): () => void {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange); // other tabs
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

// useSyncExternalStore needs referentially-stable snapshots; cache on the
// serialized form and derive the id list from the same entries.
let cache: { raw: string; entries: PipelineEntry[]; ids: string[] } = {
  raw: "[]",
  entries: [],
  ids: [],
};

function snapshot() {
  const entries = read();
  const raw = JSON.stringify(entries);
  if (raw !== cache.raw) cache = { raw, entries, ids: entries.map((e) => e.opportunity_id) };
  return cache;
}

/** Reactive list of the signed-in user's saved opportunity ids. */
export function useBookmarks(): string[] {
  return useSyncExternalStore(subscribe, () => snapshot().ids, () => cache.ids);
}

/** Reactive pipeline entries (stage + note per saved opportunity). */
export function usePipeline(): PipelineEntry[] {
  return useSyncExternalStore(subscribe, () => snapshot().entries, () => cache.entries);
}
