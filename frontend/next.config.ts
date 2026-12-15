import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every corner is taken (Anvil launcher bottom-left, the phone tab bar's
  // Settings bottom-right, brand and account up top), and the badge blocks
  // clicks in tests. Hidden; compile and runtime errors still surface.
  devIndicators: false,
  // scripts/live.sh sets this so it can run beside the mock dev server;
  // Next allows one dev server per output folder.
  distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
