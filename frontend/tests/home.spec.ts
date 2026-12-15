import { test, expect } from "@playwright/test";
import { signIn } from "./helpers";

// Search: SAM.gov search up top, suggested matches ranked against the
// lifecycle plan below. (Home is now the Overview — see navigation.spec.)

test.beforeEach(async ({ page }) => {
  await signIn(page);
  await page.goto("/search");
});

test.describe("search", () => {
  test("shows suggested opportunities with fit badges", async ({ page }) => {
    await expect(page.getByText("Suggested matches")).toBeVisible();
    const cards = page.getByTestId("opportunity-card");
    // Open solicitations plus the recompete radar's expiring awards.
    await expect(cards.first()).toBeVisible();
    expect(await cards.count()).toBeGreaterThan(4);
    await expect(page.getByText("Managed Cybersecurity & SOC Support Services")).toBeVisible();
    await expect(page.getByText("Enterprise IT Help Desk Consolidation")).toBeVisible();
  });

  test("the plan status opens the fit profile in Settings", async ({ page }) => {
    await page.getByRole("link", { name: "Lifecycle plan on file" }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole("heading", { name: "Opportunity Lifecycle plan" })).toBeVisible();
    await expect(page.getByText("Rackner-Opportunity-Lifecycle-Plan.pdf")).toBeVisible();
    await expect(page.getByText("Cybersecurity & SOC operations")).toBeVisible();
    await expect(page.getByRole("button", { name: "Replace plan (PDF)" })).toBeVisible();
  });

  test("search filters live opportunities and can be cleared", async ({ page }) => {
    await page.getByPlaceholder(/Search by keyword/).fill("devsecops");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByTestId("results")).toHaveAttribute("data-busy", "false");
    await expect(page.getByTestId("opportunity-card")).toHaveCount(1);
    await expect(page.getByTestId("opportunity-card")).toContainText(
      "Cloud Migration & DevSecOps Engineering"
    );
    await page.getByRole("button", { name: "Clear" }).click();
    await expect(page.getByText("Suggested matches")).toBeVisible();
  });

  test("card meta shows closing window, value, and incumbent", async ({ page }) => {
    const card = page
      .getByTestId("opportunity-card")
      .filter({ hasText: "Managed Cybersecurity & SOC Support Services" });
    await expect(card).toContainText("Closes in 21 days");
    await expect(card).toContainText("$8–12M / 5yr");
    await expect(card).toContainText("Incumbent: SmallCyber LLC");
  });

  test("back from an opportunity returns to the search results", async ({ page }) => {
    // search -> results (a URL) -> detail -> Back -> results.
    await page.getByPlaceholder(/Search by keyword/).fill("devsecops");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(page.getByTestId("results")).toHaveAttribute("data-busy", "false");
    await expect(page).toHaveURL(/\/search\?q=devsecops/);

    await page.getByTestId("opportunity-card").first().click();
    await expect(page).toHaveURL(/\/opportunity\//);

    await page.goBack();
    await expect(page).toHaveURL(/\/search\?q=devsecops/);
    await expect(page.getByTestId("results")).toHaveAttribute("data-busy", "false");
    await expect(page.getByTestId("opportunity-card")).toContainText(
      "Cloud Migration & DevSecOps Engineering"
    );
    await expect(page.getByPlaceholder(/Search by keyword/)).toHaveValue("devsecops");
  });

  test("a search URL is shareable — direct load renders the results", async ({ page }) => {
    await page.goto("/search?q=devsecops");
    await expect(page.getByTestId("results")).toHaveAttribute("data-busy", "false");
    await expect(page.getByTestId("opportunity-card")).toContainText(
      "Cloud Migration & DevSecOps Engineering"
    );
  });

  test("the lifecycle plan can be removed in Settings, with confirmation", async ({ page }) => {
    await page.goto("/settings");
    page.on("dialog", (d) => d.accept());
    await page.getByRole("button", { name: "Remove plan" }).click();
    // The shell's plan status flips to the add state once the plan is gone.
    await expect(page.getByRole("link", { name: "Add lifecycle plan" })).toBeVisible();
    await expect(page.getByTestId("no-plan")).toBeVisible();
  });
});
