import { test, expect } from "@playwright/test";

/** A one-page PDF with a real text layer, which the backend must parse. */
function pdf(lines: string[]): Buffer {
  const body = `BT /F1 11 Tf 50 750 Td 16 TL ${lines.map((l) => `(${l}) Tj T*`).join(" ")} ET`;
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${body.length}>>\nstream\n${body}\nendstream`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
  ];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += "xref\n0 6\n0000000000 65535 f \n";
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  return Buffer.from(`${out}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`);
}

test("sign in, track a notice, upload a PDF, cite it, remove it", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Work email").fill("demo@example.com");
  await page.getByLabel("Password").fill("local-demo-only"); // seed_live.py
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).not.toHaveURL(/login/);

  await page.goto("/opportunity/live-notice-1");
  await expect(page.getByRole("heading", { name: "Sample: Cloud Migration Support" })).toBeVisible();
  await expect(page.getByTestId("fit-donut")).toBeVisible({ timeout: 30_000 });
  await page.getByTestId("bookmark-star").click();
  await page.getByTestId("workspace-stage").selectOption("pursuing");

  const visible = (id: string) => page.getByTestId(id).filter({ visible: true });
  const sentence = "The Contractor shall provide cloud migration services to the Army";
  const chooser = page.waitForEvent("filechooser");
  await visible("upload-documents").click();
  await (await chooser).setFiles({
    name: "sow.pdf",
    mimeType: "application/pdf",
    buffer: pdf(["C.1 SCOPE OF WORK", `${sentence}.`]),
  });

  await expect(visible("uploaded-document")).toHaveText(/sow\.pdf/);
  const obligation = page.getByTestId("obligation").filter({ hasText: sentence });
  await expect(obligation).toHaveCount(1, { timeout: 30_000 });
  await obligation.getByTitle("View in the source document").click();
  await expect(page.getByTestId("cite-highlight")).toHaveText(sentence);

  // Stage and file come back from the server, not from page state.
  await page.reload();
  await expect(page.getByTestId("workspace-stage")).toHaveValue("pursuing");
  await expect(visible("uploaded-document")).toHaveText(/sow\.pdf/);

  await visible("uploaded-document").getByRole("button", { name: /Remove/ }).click();
  await expect(visible("uploaded-document")).toHaveCount(0);
  await expect(obligation).toHaveCount(0);
});
