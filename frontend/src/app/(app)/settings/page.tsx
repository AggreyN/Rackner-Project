"use client";

// Settings — the company's Opportunity Lifecycle plan (the yardstick every
// fit score is measured against) and the signed-in account. The plan used to
// live in a modal; it is durable configuration, so it gets a page.

import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Icon from "@/components/Icon";
import { useProfile } from "@/hooks/useProfile";
import { deleteLifecyclePlan, uploadLifecyclePlan } from "@/lib/api";
import { clearSession } from "@/lib/auth";

function Chips({ label, values }: { label: string; values: string[] }) {
  return (
    <div className="grid gap-2 border-t border-[#eef2f5] py-3.5 sm:grid-cols-[180px_1fr]">
      <dt className="text-sm font-medium text-[#51606f]">{label}</dt>
      <dd className="flex flex-wrap gap-1.5">
        {values.length === 0 ? (
          <span className="text-sm text-[#51606f]">None listed</span>
        ) : (
          values.map((v) => (
            <span key={v} className="rounded-full border border-[#d7dee6] bg-[#f5f7f9] px-2.5 py-0.5 text-sm text-[#16324f]">
              {v}
            </span>
          ))
        )}
      </dd>
    </div>
  );
}

export default function SettingsPage() {
  const router = useRouter();
  const { profile, reloadProfile } = useProfile();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<"upload" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const plan = profile?.lifecycle ?? null;

  async function handleFile(file: File) {
    if (file.type !== "application/pdf") {
      setError("Upload the lifecycle plan as a PDF.");
      return;
    }
    setError(null);
    setBusy("upload");
    try {
      await uploadLifecyclePlan(file);
      reloadProfile();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function handleRemove() {
    // Destructive: the plan AND everything scored against it (estimates,
    // analyses) go — same semantics as replacing it. Ask first.
    if (!window.confirm("Remove the lifecycle plan? Fit scores and analyses will reset.")) return;
    setError(null);
    setBusy("remove");
    try {
      await deleteLifecyclePlan();
      reloadProfile();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="flex-1 px-4 pb-12 pt-6 sm:px-8">
      <div className="max-w-3xl">
        <h1 className="text-2xl font-semibold text-[#16324f]">Settings</h1>

        <section className="mt-6 rounded-lg border border-[#d7dee6] bg-white p-5 sm:p-6" aria-labelledby="plan-heading">
          <h2 id="plan-heading" className="text-lg font-semibold text-[#16324f]">
            Opportunity Lifecycle plan
          </h2>
          <p className="mt-1 max-w-xl text-sm leading-relaxed text-[#51606f]">
            Parsed once into your fit profile — the yardstick every opportunity is scored against.
            Without a plan, search and suggestions stay neutral: nothing is scored or ranked.
          </p>

          {profile === null ? (
            <div className="mt-5 h-40 animate-pulse rounded bg-[#eef2f5]" aria-hidden />
          ) : plan ? (
            <>
              <div className="mt-5 flex items-center gap-3 rounded-md border border-[#d7dee6] px-4 py-3">
                <Icon name="file" className="shrink-0 text-[#51606f]" />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium text-[#16324f]">{plan.filename}</div>
                  <div className="text-xs text-[#51606f]">
                    Uploaded{" "}
                    {new Date(plan.uploaded_at).toLocaleDateString("en-US", {
                      month: "short",
                      day: "numeric",
                      year: "numeric",
                    })}
                  </div>
                </div>
                <span className="flex items-center gap-1 text-sm font-medium text-[#1e7a46]">
                  <Icon name="check" size={16} /> On file
                </span>
              </div>
              <dl className="mt-4">
                <Chips label="Capabilities" values={plan.capabilities} />
                <Chips label="NAICS codes" values={plan.naics_codes} />
                <Chips label="Target agencies" values={plan.target_agencies} />
                <Chips label="Set-asides" values={plan.set_asides} />
              </dl>
            </>
          ) : (
            <div className="mt-5 rounded-md border border-dashed border-[#c3cdd7] bg-[#f8fafb] p-5" data-testid="no-plan">
              <p className="text-sm font-medium text-[#16324f]">No plan on file</p>
              <p className="mt-1 text-sm text-[#51606f]">
                Upload your plan to score opportunities against your capabilities, NAICS codes,
                target agencies and set-asides.
              </p>
            </div>
          )}

          {error && (
            <p role="alert" className="mt-4 text-sm text-[#a3231f]">
              {error}
            </p>
          )}

          {profile !== null && (
            <div className="mt-5 flex flex-wrap gap-3">
              <button
                onClick={() => inputRef.current?.click()}
                disabled={busy !== null}
                className="flex items-center gap-2 rounded-lg bg-[#16324f] px-4 py-2.5 text-sm font-semibold text-white hover:bg-[#0f2438] disabled:opacity-60"
              >
                <Icon name="upload" size={16} />
                {busy === "upload" ? "Parsing plan…" : plan ? "Replace plan (PDF)" : "Upload plan (PDF)"}
              </button>
              {plan && (
                <button
                  onClick={() => void handleRemove()}
                  disabled={busy !== null}
                  data-testid="remove-plan"
                  className="rounded-lg border border-[#e4c7c6] px-4 py-2.5 text-sm font-semibold text-[#a3231f] hover:bg-[#fbf1f1] disabled:opacity-60"
                >
                  {busy === "remove" ? "Removing…" : "Remove plan"}
                </button>
              )}
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf"
                className="hidden"
                data-testid="plan-input"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = ""; // re-picking the same file must fire again
                  if (f) void handleFile(f);
                }}
              />
            </div>
          )}
        </section>

        <section className="mt-5 rounded-lg border border-[#d7dee6] bg-white p-5 sm:p-6" aria-labelledby="account-heading">
          <h2 id="account-heading" className="text-lg font-semibold text-[#16324f]">
            Account
          </h2>
          <dl className="mt-3">
            <div className="grid gap-1 border-t border-[#eef2f5] py-3 sm:grid-cols-[180px_1fr]">
              <dt className="text-sm font-medium text-[#51606f]">Name</dt>
              <dd className="text-sm text-[#16324f]">{profile?.user.username ?? "—"}</dd>
            </div>
            <div className="grid gap-1 border-t border-[#eef2f5] py-3 sm:grid-cols-[180px_1fr]">
              <dt className="text-sm font-medium text-[#51606f]">Email</dt>
              <dd className="text-sm text-[#16324f]">{profile?.user.email ?? "—"}</dd>
            </div>
            <div className="grid gap-1 border-t border-[#eef2f5] py-3 sm:grid-cols-[180px_1fr]">
              <dt className="text-sm font-medium text-[#51606f]">Organization</dt>
              <dd className="text-sm text-[#16324f]">{profile?.user.org ?? "—"}</dd>
            </div>
          </dl>
          <button
            onClick={() => {
              clearSession();
              router.replace("/login");
            }}
            className="mt-3 flex items-center gap-2 rounded-lg border border-[#d7dee6] px-4 py-2.5 text-sm font-semibold text-[#16324f] hover:bg-[#f5f7f9]"
          >
            <Icon name="signOut" size={16} />
            Sign out
          </button>
        </section>
      </div>
    </main>
  );
}
