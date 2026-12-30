"use client";

// The signed-in frame: a navy rail on desktop (icons only below 1280px so the
// opportunity workspace keeps its split pane), a top bar + bottom tab bar on
// tablets and phones. It also carries the lifecycle-plan status and the
// account menu, which used to live in TopBar.

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { clearSession } from "@/lib/auth";
import { SAVE_FAILED_EVENT, usePipeline } from "@/lib/bookmarks";
import { useProfile } from "@/hooks/useProfile";
import Icon, { type IconName } from "./Icon";

const NAV: Array<{ href: string; label: string; icon: IconName }> = [
  { href: "/", label: "Overview", icon: "overview" },
  { href: "/search", label: "Search", icon: "search" },
  { href: "/pipeline", label: "Pipeline", icon: "pipeline" },
  { href: "/recompetes", label: "Recompetes", icon: "radar" },
  { href: "/settings", label: "Settings", icon: "settings" },
];

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/";
  return pathname === href || pathname.startsWith(href + "/");
}

/** Pipeline = tracked opportunities still in play. */
function useNavCounts(): Record<string, number | undefined> {
  const active = usePipeline().filter((e) => !["won", "lost", "no_bid"].includes(e.stage)).length;
  return { "/pipeline": active };
}

function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <Link href="/" className="flex items-center gap-2.5 text-white" aria-label="Rackner FDI home">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-white">
        <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
          <path d="M7 0l7 7-7 7-7-7z" fill="#16324f" />
        </svg>
      </span>
      {!compact && (
        <span className="leading-tight">
          <span className="block text-[15px] font-bold">Rackner FDI</span>
          <span className="block text-xs text-[#b9c7d6]">Federal Document Intelligence</span>
        </span>
      )}
    </Link>
  );
}

function AccountMenu({ placement }: { placement: "up" | "down" }) {
  const router = useRouter();
  const { profile } = useProfile();
  const [open, setOpen] = useState(false);
  const name = profile ? (profile.user.username ?? profile.user.email.split("@")[0]) : "";
  return (
    <div className="relative">
      <button
        onClick={() => setOpen(!open)}
        aria-label="Account menu"
        aria-expanded={open}
        className="flex items-center gap-2.5 rounded-md p-1 text-left text-white hover:bg-white/10"
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-white text-xs font-bold text-[#16324f]">
          {profile?.user.initials ?? "·"}
        </span>
        {placement === "up" && (
          <span className="hidden min-w-0 text-sm xl:block">
            <span className="block truncate font-medium">{name}</span>
          </span>
        )}
      </button>
      {open && (
        <div
          className={
            "absolute z-50 w-56 border border-[#d7dee6] bg-white py-1 shadow-[0_8px_24px_rgba(22,50,79,.18)] " +
            (placement === "up" ? "bottom-full left-0 mb-2" : "right-0 top-full mt-2")
          }
        >
          <div className="truncate px-3 py-2 text-xs text-[#51606f]">{profile?.user.email}</div>
          <button
            onClick={() => {
              clearSession();
              router.replace("/login");
            }}
            className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-[#16324f] hover:bg-[#f5f7f9]"
          >
            <Icon name="signOut" size={16} />
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function PlanStatus({ compact }: { compact: boolean }) {
  const { profile } = useProfile();
  if (!profile) return null;
  const hasPlan = !!profile.lifecycle;
  const label = hasPlan ? "Lifecycle plan on file" : "Add lifecycle plan";
  return (
    <Link
      href="/settings"
      title={label}
      aria-label={label}
      className={
        "flex items-center gap-2 rounded-md px-2.5 py-2 text-sm " +
        (hasPlan ? "text-[#9fd8b6] hover:bg-white/10" : "bg-[#fbf4e6] text-[#7a5416] hover:bg-[#f6ecd6]")
      }
    >
      <Icon name={hasPlan ? "check" : "upload"} size={16} className="shrink-0" />
      {!compact && <span className="hidden truncate xl:inline">{label}</span>}
    </Link>
  );
}

/** Stars, stages and notes save in the background; say so when one doesn't. */
function SaveFailed() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const show = () => setShown(true);
    window.addEventListener(SAVE_FAILED_EVENT, show);
    return () => window.removeEventListener(SAVE_FAILED_EVENT, show);
  }, []);
  if (!shown) return null;
  return (
    <div
      role="alert"
      data-testid="save-failed"
      className="fixed inset-x-4 top-4 z-40 mx-auto flex max-w-md items-center justify-between gap-3 rounded-lg border border-[#a3231f] bg-white px-4 py-3 text-sm text-[#a3231f]"
    >
      That change wasn&apos;t saved. Check your connection and try again.
      <button onClick={() => setShown(false)} aria-label="Dismiss" className="rounded p-1">
        <Icon name="close" size={16} />
      </button>
    </div>
  );
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const counts = useNavCounts();

  return (
    <>
      <SaveFailed />
      {/* desktop rail */}
      <aside className="on-navy fixed inset-y-0 left-0 z-30 hidden w-16 flex-col bg-[#16324f] px-2.5 py-4 lg:flex xl:w-[232px] xl:px-3.5">
        <div className="px-1 xl:hidden">
          <Brand compact />
        </div>
        <div className="hidden px-1 xl:block">
          <Brand />
        </div>
        <nav aria-label="Main" className="mt-7 space-y-1">
          {NAV.map((item) => {
            const active = isActive(pathname, item.href);
            const count = counts[item.href];
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                title={item.label}
                data-testid={`nav-${item.label.toLowerCase()}`}
                className={
                  "relative flex items-center gap-3 rounded-md px-2.5 py-2.5 text-sm " +
                  (active
                    ? "bg-white/12 font-semibold text-white"
                    : "text-[#c5d2df] hover:bg-white/8 hover:text-white")
                }
              >
                <Icon name={item.icon} className="shrink-0" />
                <span className="hidden flex-1 xl:inline">{item.label}</span>
                {count !== undefined && count > 0 && (
                  <span
                    className="tabular absolute right-1 top-1 text-[11px] font-semibold text-[#b9c7d6] xl:static xl:text-xs"
                    data-testid={`nav-count-${item.label.toLowerCase()}`}
                  >
                    {count}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>
        <div className="mt-auto space-y-2 border-t border-white/15 pt-3">
          <PlanStatus compact={false} />
          <AccountMenu placement="up" />
        </div>
      </aside>

      {/* tablet / phone top bar */}
      <header className="on-navy sticky top-0 z-30 flex h-13 items-center justify-between bg-[#16324f] px-4 lg:hidden">
        <Brand compact />
        <span className="text-sm font-semibold text-white" data-testid="mobile-title">
          {NAV.find((n) => isActive(pathname, n.href))?.label ?? ""}
        </span>
        <div className="flex items-center gap-1.5">
          <PlanStatus compact />
          <AccountMenu placement="down" />
        </div>
      </header>

      <div className="flex min-h-dvh flex-col pb-16 lg:pb-0 lg:pl-16 xl:pl-[232px]">
        {children}
      </div>

      {/* tablet / phone tab bar */}
      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 grid h-16 grid-cols-5 border-t border-[#d7dee6] bg-white lg:hidden"
      >
        {NAV.map((item) => {
          const active = isActive(pathname, item.href);
          const count = counts[item.href];
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={
                "relative flex flex-col items-center justify-center gap-1 text-xs " +
                (active ? "font-semibold text-[#16324f]" : "text-[#51606f]")
              }
            >
              <Icon name={item.icon} size={20} />
              {item.label}
              {count !== undefined && count > 0 && (
                <span className="tabular absolute left-1/2 top-1.5 ml-2 rounded-full bg-[#16324f] px-1.5 text-[11px] font-semibold leading-4 text-white">
                  {count}
                </span>
              )}
            </Link>
          );
        })}
      </nav>
    </>
  );
}
