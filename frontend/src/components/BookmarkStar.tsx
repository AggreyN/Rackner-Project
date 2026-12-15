"use client";

// The track/untrack toggle: a star adds the opportunity to the pipeline at
// "Watching". Lives inside opportunity cards (which are links), so it must
// swallow the click — starring is not navigating.

import { toggleBookmark, useBookmarks } from "@/lib/bookmarks";
import Icon from "./Icon";

export default function BookmarkStar({ id, size = "sm" }: { id: string; size?: "sm" | "md" }) {
  const saved = useBookmarks().includes(id);
  const label = saved ? "Stop tracking" : "Track in pipeline";
  return (
    <button
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggleBookmark(id);
      }}
      aria-pressed={saved}
      aria-label={label}
      title={label}
      data-testid="bookmark-star"
      className={
        "rounded p-0.5 transition-colors " +
        (saved ? "text-[#9a6a1e] hover:text-[#7a5416]" : "text-[#9aa7b4] hover:text-[#9a6a1e]")
      }
    >
      <Icon name="star" size={size === "md" ? 22 : 18} filled={saved} />
    </button>
  );
}
