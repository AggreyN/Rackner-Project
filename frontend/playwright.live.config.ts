import { defineConfig, devices } from "@playwright/test";

// Website against the real backend. Run with scripts/live.sh --check, which
// starts both servers.
export default defineConfig({
  testDir: "./tests-live",
  workers: 1,
  reporter: "list",
  use: { baseURL: "http://localhost:3200" },
  projects: [{ name: "desktop", use: { ...devices["Desktop Chrome"] } }],
});
