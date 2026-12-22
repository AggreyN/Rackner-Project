import { test, expect } from "@playwright/test";

// live.sh --check blocks outside calls, so this is also the outage case: the
// page must show saved contracts, not an error or a blank table.
test("recompetes show saved contracts while USAspending is down", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").fill("demo@example.com");
  await page.getByLabel("Password").fill("local-demo-only"); // seed_live.py
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto("/recompetes");
  const rows = page.getByTestId("recompete-row");
  await expect(rows).toHaveCount(1, { timeout: 30_000 });
  await expect(rows).toContainText("Sample: Network Operations");
});
