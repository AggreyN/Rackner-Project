import { test, expect, type Page } from "@playwright/test";
import { isDesktop, signIn } from "./helpers";

// Uploading hand-downloaded PDFs to a notice already in the app: the document
// and analysis update in place, and the notice keeps its pipeline stage.

const pdf = (name: string) => ({
  name,
  mimeType: "application/pdf",
  buffer: Buffer.from(`%PDF-1.4\n% ${name}\n%%EOF`),
});

type Upload = { name: string; mimeType: string; buffer: Buffer };

// The control is in both panes; below lg only one pane shows at a time.
const visible = (page: Page, testId: string) =>
  page.getByTestId(testId).filter({ visible: true });

async function upload(page: Page, files: Upload[]) {
  const chooser = page.waitForEvent("filechooser");
  await visible(page, "upload-documents").click();
  await (await chooser).setFiles(files);
}

const uploadedObligations = (page: Page) =>
  page.getByTestId("obligation").filter({ hasText: "quarterly compliance report" });

test.beforeEach(async ({ page }) => {
  await signIn(page);
});

test("two PDFs join the notice, which is analyzed again and keeps its stage", async ({
  page,
}, testInfo) => {
  await page.goto("/opportunity/darpa-zt-baa-21");
  await expect(page.getByTestId("fit-donut")).toBeVisible();
  const uploads = visible(page, "document-uploads");
  await expect(uploads).toContainText("2 attachments have not loaded");
  await expect(uploads).toContainText("visible to everyone at Rackner");
  const samLink = uploads.getByRole("link", { name: "View on SAM.gov" });
  await expect(samLink).toHaveAttribute("href", /^https:\/\/sam\.gov\//);
  await expect(samLink).toHaveAttribute("target", "_blank");
  await expect(samLink).toHaveAttribute("rel", /noopener/);

  await page.getByTestId("bookmark-star").click();
  await page.getByTestId("workspace-stage").selectOption("pursuing");

  await upload(page, [pdf("pws.pdf"), pdf("amendment-1.pdf")]);
  await expect(visible(page, "uploaded-document")).toHaveText([/pws\.pdf/, /amendment-1\.pdf/]);
  await expect(page.getByTestId("analysis-loading")).toBeVisible();
  await expect(uploadedObligations(page)).toHaveCount(2);
  await expect(page.getByTestId("workspace-stage")).toHaveValue("pursuing");

  // The new citation opens the uploaded section.
  await uploadedObligations(page).first().getByTitle("View in the source document").click();
  await expect(page.getByTestId("cite-highlight")).toContainText("quarterly compliance report");
  await expect(page.getByRole("heading", { name: /^pws\.pdf/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^amendment-1\.pdf/ })).toBeVisible();

  // Below lg this is the Source tab, which has its own copy of the control.
  await expect(visible(page, "upload-documents")).toHaveCount(1);
  if (!isDesktop(testInfo)) {
    await expect(visible(page, "uploaded-document")).toHaveCount(2);
  }
});

test("removing a file drops its sections, and a late analysis never brings it back", async ({
  page,
}) => {
  await page.goto("/opportunity/disa-soc-0042");
  await expect(page.getByTestId("fit-donut")).toBeVisible();
  await upload(page, [pdf("pws.pdf")]);

  // Remove while the analysis that includes the file is still loading.
  await page.getByRole("button", { name: "Remove pws.pdf" }).filter({ visible: true }).click();
  await expect(visible(page, "uploaded-document")).toHaveCount(0);
  await expect(page.getByTestId("analysis-loading")).toBeVisible();
  await expect(page.getByTestId("fit-donut")).toBeVisible();
  expect(await uploadedObligations(page).count()).toBe(0); // no retry: must hold at once
  await expect(page.getByTestId("obligation")).toHaveCount(4);
  await expect(page.getByRole("heading", { name: /^pws\.pdf/, includeHidden: true })).toHaveCount(0);
});

test("a non-PDF is refused and the current content stays", async ({ page }) => {
  await page.goto("/opportunity/disa-soc-0042");
  await expect(page.getByTestId("fit-donut")).toBeVisible();
  await upload(page, [
    pdf("pws.pdf"),
    { name: "pricing.txt", mimeType: "text/plain", buffer: Buffer.from("not a pdf") },
  ]);
  await expect(visible(page, "document-uploads").getByRole("alert")).toContainText(
    "pricing.txt is not a PDF"
  );
  await expect(visible(page, "uploaded-document")).toHaveCount(0); // all or nothing
  await expect(page.getByTestId("fit-donut")).toBeVisible();
  await expect(page.getByTestId("obligation")).toHaveCount(4);
});

test("a recompete shows its uploaded document", async ({ page }, testInfo) => {
  await page.goto("/opportunity/army-soc-w15p7t");
  await expect(page.getByTestId("no-solicitation")).toBeVisible();
  await expect(page.getByRole("link", { name: "View on SAM.gov" })).toHaveCount(0);

  if (!isDesktop(testInfo)) await page.getByRole("button", { name: "Source doc" }).click();
  await expect(page.getByTestId("source-unavailable")).toBeVisible();
  await upload(page, [pdf("current-contract.pdf")]);
  await expect(page.getByTestId("source-unavailable")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: /^current-contract\.pdf/ })).toBeVisible();

  if (!isDesktop(testInfo)) {
    await page.getByRole("button", { name: "Analysis", exact: true }).click();
  }
  await expect(uploadedObligations(page)).toHaveCount(1);
});

// The app can't tell which SAM attachment an upload replaces, so with uploads
// present it must not keep asking for files or call them unreadable.
for (const { id, notice, prompted } of [
  { id: "darpa-zt-baa-21", notice: "attachments-pending", prompted: true },
  { id: "va-helpdesk-2201", notice: "attachments-unreadable", prompted: false },
]) {
  test(`${notice} message turns neutral once files are uploaded`, async ({ page }, testInfo) => {
    await page.goto(`/opportunity/${id}`);
    if (!isDesktop(testInfo)) await page.getByRole("button", { name: "Source doc" }).click();
    const prompt = visible(page, "document-uploads").getByText(/not loaded from SAM\.gov/);
    await expect(page.getByTestId(notice)).toBeVisible();
    await expect(prompt).toHaveCount(prompted ? 1 : 0);

    await upload(page, [pdf("attachment.pdf")]);
    await expect(page.getByTestId("attachments-with-uploads")).toContainText(
      "Uploaded files are included"
    );
    await expect(page.getByTestId(notice)).toHaveCount(0);
    await expect(prompt).toHaveCount(0);

    // Back to the original message when the last upload is removed.
    await page.getByRole("button", { name: "Remove attachment.pdf" }).filter({ visible: true }).click();
    await expect(page.getByTestId(notice)).toBeVisible();
    await expect(prompt).toHaveCount(prompted ? 1 : 0);
  });
}
