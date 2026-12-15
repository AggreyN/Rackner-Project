import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Every corner is taken (Anvil launcher bottom-left, the phone tab bar's
  // Settings bottom-right, brand and account up top), and the badge blocks
  // clicks in tests. Hidden; compile and runtime errors still surface.
  devIndicators: false,
};

export default nextConfig;
