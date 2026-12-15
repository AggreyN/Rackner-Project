"use client";

// The signed-in user's profile (and lifecycle plan), loaded once by the app
// shell and shared by every page — the plan chip, Overview's ranking, the
// neutral-mode notes and Settings all read the same copy, and a plan change
// in Settings refreshes all of them.

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { getProfile } from "@/lib/api";
import type { Profile } from "@/lib/types";

interface ProfileState {
  email: string | null;
  profile: Profile | null;
  reloadProfile: () => void;
}

const ProfileContext = createContext<ProfileState>({
  email: null,
  profile: null,
  reloadProfile: () => {},
});

export function ProfileProvider({
  email,
  children,
}: {
  email: string | null;
  children: React.ReactNode;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const reloadProfile = useCallback(() => {
    if (email) getProfile(email).then(setProfile).catch(() => {});
  }, [email]);
  useEffect(reloadProfile, [reloadProfile]);
  return (
    <ProfileContext.Provider value={{ email, profile, reloadProfile }}>
      {children}
    </ProfileContext.Provider>
  );
}

export function useProfile(): ProfileState {
  return useContext(ProfileContext);
}
