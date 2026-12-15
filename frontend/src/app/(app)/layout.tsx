"use client";

// Every signed-in screen shares this frame: auth guard, the profile, the
// pipeline's server hydration, and the navigation shell. Layouts persist
// across navigation, so all of that happens once per visit, not per page.

import { useEffect } from "react";
import AppShell from "@/components/AppShell";
import { ProfileProvider } from "@/hooks/useProfile";
import { useRequireAuth } from "@/hooks/useRequireAuth";
import { hydrateBookmarks } from "@/lib/bookmarks";

export default function SignedInLayout({ children }: { children: React.ReactNode }) {
  const { ready, email } = useRequireAuth();

  useEffect(() => {
    if (ready) void hydrateBookmarks();
  }, [ready, email]);

  if (!ready) return <main className="min-h-dvh bg-[#f5f7f9]" />;

  return (
    <ProfileProvider email={email}>
      <AppShell>{children}</AppShell>
    </ProfileProvider>
  );
}
