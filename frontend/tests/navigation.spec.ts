import { readFile } from "node:fs/promises";
import { test, expect, type Page } from "@playwright/test";
import { signIn } from "./helpers";

// The app shell and the screens it added: Overview (capture timeline),
// Pipeline (stages + notes), Recompetes (runway rows), Settings.

const EMAIL = "remy@rackner.com";

/** Seed a pipeline straight into the per-user store before the app loads. */
async function seedPipeline(page: Page, entries: Array<[string, string, string?]>) {
  await page.addInitScript(
    ([email, rows]) => {
      // Init scripts re-run on every load; seed once so reloads keep edits.
      if (localStorage.getItem(`fdi_bookmarks::${email}`)) return;
      localStorage.setItem(
        `fdi_bookmarks::${email}`,
        JSON.stringify(
          rows.map(([id, stage, note]) => ({
            opportunity_id: id,
            stage,
            note: note ?? "",
            updated_at: null,
          }))
        )
      );
    },
    [EMAIL, entries] as const
  );
}

test("every section is one click away and marks itself current", async ({ page }) => {
  await signIn(page);
  await page.goto("/");
  for (const [name, path] of [
    ["Search", "/search"],
    ["Pipeline", "/pipeline"],
    ["Recompetes", "/recompetes"],
    ["Settings", "/settings"],
    ["Overview", "/"],
  ] as const) {
    const link = page.getByRole("navigation", { name: "Main" }).getByRole("link", { name });
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${path === "/" ? "/$" : path}`));
    await expect(link).toHaveAttribute("aria-current", "page");
  }
});

test("overview lays tracked deadlines and recompetes on the capture timeline", async ({ page }) => {
  await signIn(page);
  await seedPipeline(page, [
    ["darpa-zt-baa-21", "qualifying"],
    ["disa-soc-0042", "pursuing"],
  ]);
  await page.goto("/");

  const timeline = page.getByTestId("capture-timeline");
  await expect(timeline).toBeVisible();
  await expect(page.getByTestId("capture-window-band")).toBeVisible();
  // Two tracked deadlines plus the expiring awards from USAspending.
  await expect(timeline.getByRole("link", { name: /Zero-Trust Architecture Advisory.*9 days/ })).toBeVisible();
  expect(await timeline.getByTestId("timeline-mark").count()).toBeGreaterThanOrEqual(4);

  // Closing soon lists tracked deadlines soonest first, with their stage.
  const closing = page.getByTestId("closing-soon").getByRole("link");
  await expect(closing.nth(1)).toContainText("Zero-Trust Architecture Advisory");
  await expect(closing.nth(1)).toContainText("Qualifying");
  await expect(page.getByTestId("pipeline-summary")).toContainText("Pursuing");

  // A timeline mark is a way into the opportunity.
  await timeline.getByRole("link", { name: /Zero-Trust Architecture Advisory/ }).click();
  await expect(page).toHaveURL(/\/opportunity\/darpa-zt-baa-21/);
});

test("moving a card between stages and adding a note stick", async ({ page }) => {
  await signIn(page);
  await seedPipeline(page, [["navy-pcte-0118", "watching"]]);
  await page.goto("/pipeline");

  const card = page.getByTestId("pipeline-card").filter({ hasText: "Navy PCTE" });
  await card.getByTestId("stage-select").selectOption("pursuing");
  await expect(page.getByTestId("column-pursuing").getByTestId("pipeline-card")).toHaveCount(1);
  await expect(page.getByTestId("column-watching").getByTestId("pipeline-card")).toHaveCount(0);

  await card.getByRole("button", { name: /Add a note/ }).click();
  await card.getByRole("textbox").fill("Ask the CO about the IL5 timeline");
  await card.getByRole("textbox").blur();
  await expect(card).toContainText("Ask the CO about the IL5 timeline");

  // Survives a reload: it lives in the per-user store, not component state.
  await page.reload();
  const reloaded = page.getByTestId("column-pursuing").getByTestId("pipeline-card");
  await expect(reloaded).toContainText("Ask the CO about the IL5 timeline");
});

test("the pipeline downloads as a CSV that keeps notes as plain text", async ({ page }) => {
  await signIn(page);
  await page.goto("/pipeline");
  await expect(page.getByTestId("pipeline-empty")).toBeVisible();
  await expect(page.getByTestId("download-csv")).toHaveCount(0);

  await seedPipeline(page, [["navy-pcte-0118", "pursuing"], ["army-soc-w15p7t", "no_bid"]]);
  await page.goto("/pipeline");
  const card = page.getByTestId("pipeline-card").filter({ hasText: "Navy PCTE" });
  await card.getByRole("button", { name: /Add a note/ }).click();
  await card.getByRole("textbox").fill('=SUM(1,2) ask "CO"\nsecond line');
  await card.getByRole("textbox").blur();

  const download = page.waitForEvent("download");
  await page.getByTestId("download-csv").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^fdi-pipeline-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await readFile(await file.path(), "utf8");
  expect(csv.startsWith('\uFEFF"Opportunity Name","Agency"')).toBe(true);
  expect(csv).toContain('"Navy PCTE Cyber Training Environment Support","Dept. of the Navy","NAVWAR","Pursuing"');
  expect(csv).toContain(`"'=SUM(1,2) ask ""CO""\nsecond line"`);
  expect(csv).toContain('"Army Enterprise SOC Operations","Dept. of the Army","PEO EIS","No-bid","Recompete"');
  expect(csv).toContain('"Alliant 2"');
  expect(csv).toContain('/opportunity/navy-pcte-0118"');
});

test("the workspace shows the stage once an opportunity is tracked", async ({ page }) => {
  await signIn(page);
  await page.goto("/opportunity/disa-soc-0042");
  await expect(page.getByTestId("workspace-stage")).toHaveCount(0);
  await page.getByTestId("bookmark-star").click();
  await expect(page.getByTestId("workspace-stage")).toHaveValue("watching");
  await page.getByTestId("workspace-stage").selectOption("qualifying");

  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Pipeline" }).click();
  await expect(page.getByTestId("column-qualifying")).toContainText("Managed Cybersecurity");
});

test("recompetes filter to the capture window", async ({ page }) => {
  await signIn(page);
  await page.goto("/recompetes");
  const rows = page.getByTestId("recompete-row");
  await expect(rows.first()).toBeVisible();
  const all = await rows.count();

  await page.getByTestId("recompete-view-window").click();
  await expect(page.getByTestId("recompete-view-window")).toHaveAttribute("aria-pressed", "true");
  const months = await page.getByTestId("recompete-row").allInnerTexts();
  expect(months.length).toBeGreaterThan(0);
  expect(months.length).toBeLessThan(all);
  for (const text of months) {
    const m = Number(text.match(/(\d+) mo/)?.[1]);
    expect(m).toBeGreaterThanOrEqual(12);
    expect(m).toBeLessThanOrEqual(18);
  }
});

test("overview goes neutral without a lifecycle plan", async ({ page }) => {
  await signIn(page);
  await page.goto("/settings");
  page.once("dialog", (d) => d.accept());
  await page.getByTestId("remove-plan").click();
  await expect(page.getByTestId("no-plan")).toBeVisible();

  // Client-side navigation keeps the mock's in-memory state (no reload).
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Overview" }).click();
  const panel = page.getByTestId("top-matches");
  await expect(panel.getByRole("heading", { name: "Newest opportunities" })).toBeVisible();
  await expect(panel).not.toContainText(/~?\d+\s*est\./);
});
