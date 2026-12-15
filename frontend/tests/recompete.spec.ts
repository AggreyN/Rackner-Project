import { test, expect, type Page } from "@playwright/test";
import { selectTiming, signIn as signInSession } from "./helpers";

// The recompete radar: find contracts expiring 12–18 months out, which is
// when capture work can still shape the requirement.

async function signIn(page: Page) {
  await page.goto("/login");
  await page.getByLabel("Work email").fill("remy@rackner.com");
  await page.getByLabel("Password").fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  // Sign-in lands on Overview; these tests work from Search.
  await expect(page.getByTestId("capture-timeline")).toBeVisible();
  await page.goto("/search");
  await expect(page.getByRole("heading", { name: "Find your next opportunity" })).toBeVisible();
}

test("recompete window returns only awards expiring in 12-18 months", async ({ page }) => {
  await signIn(page);
  await selectTiming(page, "recompete");

  const cards = page.getByTestId("opportunity-card");
  await expect(cards.first()).toBeVisible();

  // Every result is an expiring award inside the window.
  const count = await cards.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const card = cards.nth(i);
    await expect(card).toHaveAttribute("data-kind", "expiring_award");
    const text = await card.innerText();
    const months = Number(text.match(/Expires in (\d+) months/)?.[1]);
    expect(months).toBeGreaterThanOrEqual(12);
    expect(months).toBeLessThanOrEqual(18);
  }
});

test("the window excludes awards that are too early or too late", async ({ page }) => {
  await signIn(page);

  // allInnerTexts() is a one-shot snapshot: taken a frame early it captures
  // the PREVIOUS window's cards and fails under parallel load. expect.poll
  // re-reads until the assertion holds (or times out), which is what makes
  // these two transitions reliable rather than usually-reliable.
  const cardText = async () =>
    (await page.getByTestId("opportunity-card").allInnerTexts()).join(" ");

  // ≤24mo includes the 8-month and 22-month awards...
  await selectTiming(page, "expiring_soon");
  await expect.poll(cardText).toContain("Cyber Range Sustainment"); // 8 months — too late
  await expect.poll(cardText).toContain("DHS Zero-Trust"); // 22 months — too early

  // ...the 12–18 window drops both.
  await selectTiming(page, "recompete");
  await expect.poll(cardText).not.toContain("Cyber Range Sustainment");
  await expect.poll(cardText).not.toContain("DHS Zero-Trust");
});

test("in-window awards are tagged as the capture window", async ({ page }) => {
  await signIn(page);
  await selectTiming(page, "recompete");
  await expect(page.getByTestId("recompete-tag").first()).toHaveText(/Capture window/);
});

test("open solicitations filter excludes expiring awards", async ({ page }) => {
  await signIn(page);
  await selectTiming(page, "open");
  const cards = page.getByTestId("opportunity-card");
  await expect(cards.first()).toBeVisible();
  const count = await cards.count();
  for (let i = 0; i < count; i++) {
    await expect(cards.nth(i)).not.toHaveAttribute("data-kind", "expiring_award");
  }
});

test("a recompete has no obligations but keeps spend and fit", async ({ page }) => {
  await signIn(page);
  await selectTiming(page, "recompete");
  await page.getByTestId("opportunity-card").first().click();

  // Fit is still scored...
  await expect(page.getByTestId("fit-donut")).toBeVisible();
  // ...but there is no RFP to cite yet.
  await expect(page.getByTestId("no-solicitation")).toBeVisible();
  await expect(page.getByTestId("spend-panel")).toBeVisible();
});

// Task orders under a contract vehicle are usually only biddable by vehicle
// holders, so recompetes name the vehicle when USAspending gives one.
test("recompetes name their contract vehicle, standalone awards show none", async ({ page }) => {
  await signInSession(page);
  await page.goto("/recompetes");
  const row = (title: string) => page.getByTestId("recompete-row").filter({ hasText: title });
  await expect(row("Army Enterprise SOC").getByTestId("vehicle-label")).toHaveText("Task order on Alliant 2");
  await expect(row("DISA Network Operations").getByTestId("vehicle-label")).toHaveText(
    "Task order on vehicle HC102821D0004"
  );
  await expect(row("Navy Cloud Hosting")).toBeVisible();
  await expect(row("Navy Cloud Hosting").getByTestId("vehicle-label")).toHaveCount(0);

  // Same label on the search card.
  await page.goto("/search");
  await selectTiming(page, "expiring_soon");
  const card = (title: string) => page.getByTestId("opportunity-card").filter({ hasText: title });
  await expect(card("Army Enterprise SOC").getByTestId("vehicle-label")).toHaveText("Task order on Alliant 2");
  await expect(card("Navy Cloud Hosting")).toBeVisible();
  await expect(card("Navy Cloud Hosting").getByTestId("vehicle-label")).toHaveCount(0);
});
