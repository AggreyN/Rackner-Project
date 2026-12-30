import { test, expect } from "@playwright/test";

test("pipeline failures are shown and lose nothing", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").fill("demo@example.com");
  await page.getByLabel("Password").fill("local-demo-only"); // seed_live.py
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/login/);
  // The sample award: upload.spec.ts expects the sample notice untracked.
  const id = "CONT_AWD_0005_9700_W52P1J07D0008_9700";
  await page.goto(`/opportunity/${id}`);
  await page.getByTestId("bookmark-star").click();
  await expect(page.getByTestId("workspace-stage")).toHaveValue("watching");

  const peeks: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "GET" && r.url().includes(`/opportunities/${id}`)) peeks.push(r.url());
  });
  await page.goto("/pipeline");
  const card = page.getByTestId("pipeline-card");
  await expect(card).toHaveCount(1);
  expect(peeks.length).toBeGreaterThan(0);
  expect(peeks.every((u) => u.endsWith("?peek=true"))).toBe(true);

  // The note save hangs, then fails, after a stage change has been saved.
  let fail = () => {};
  const held = new Promise<void>((resolve) => (fail = resolve));
  await page.route("**/pipeline/*", async (route) => {
    if (route.request().method() !== "PATCH" || !route.request().postData()?.includes("note")) return route.continue();
    await held;
    await route.abort();
  });
  await card.getByRole("button", { name: /Add a note/ }).click();
  await card.getByRole("textbox").fill("Ask about the incumbent");
  await card.getByRole("textbox").blur();
  await card.getByTestId("stage-select").selectOption("qualifying");
  fail();

  await expect(page.getByTestId("save-failed")).toBeVisible();
  await expect(card.getByRole("textbox")).toHaveValue("Ask about the incumbent");
  await expect(card.getByTestId("stage-select")).toHaveValue("qualifying");

  // An item that fails to load is reported, not dropped.
  await page.route("**/opportunities/*?peek=true", (route) =>
    route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" }, body: "{}" })
  );
  await page.goto("/pipeline");
  await expect(page.getByTestId("pipeline-failed")).toContainText("1 tracked opportunity");
  await expect(page.getByTestId("pipeline-empty")).toHaveCount(0);
});
