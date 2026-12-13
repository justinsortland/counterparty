import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { buildTextPdf } from "../lib/documents/__tests__/pdf-fixtures";
import { account, admin, createSubmission, db } from "./support";

const pdf = (name: string, text: string) => ({
  name,
  mimeType: "application/pdf",
  buffer: Buffer.from(buildTextPdf([text])),
});

async function uploadAs(page: Page, file: ReturnType<typeof pdf>, shownAs: string) {
  await page.locator("input[type=file]").setInputFiles(file);
  await page.getByRole("button", { name: /upload/i }).click();
  await expect(page.getByRole("link", { name: shownAs, exact: true })).toBeVisible();
}

const download = async (page: Page, name: string) => {
  const href = await page.getByRole("link", { name, exact: true }).getAttribute("href");
  return Buffer.from(await (await page.context().request.get(href!)).body());
};

test("keeps attachments with the same name separate, and numbers them", async ({ browser }) => {
  const { page } = await account(browser, "samename");
  const submissionId = await createSubmission(page, "Same names");
  const first = pdf("small_pdf.pdf", "first upload");
  const second = pdf("small_pdf.pdf", "second upload, a little longer");
  const third = pdf("small_pdf.pdf", "third upload, longer again than the second");

  await uploadAs(page, first, "small_pdf.pdf");
  await uploadAs(page, second, "small_pdf (2).pdf");
  await uploadAs(page, third, "small_pdf (3).pdf");
  await uploadAs(page, pdf("small_pdf (2).pdf", "numbered upload"), "small_pdf (4).pdf");

  const rows = await db.artifact.findMany({ where: { submissionId }, orderBy: { createdAt: "asc" } });
  expect(rows.map((r) => r.fileName)).toEqual(["small_pdf.pdf", "small_pdf (2).pdf", "small_pdf (3).pdf", "small_pdf (4).pdf"]);
  expect(new Set(rows.map((r) => r.storagePath)).size).toBe(4);
  expect(rows.slice(0, 3).map((r) => r.sizeBytes)).toEqual([first, second, third].map((f) => f.buffer.length));
  expect(rows.every((r) => r.mimeType === "application/pdf")).toBe(true);

  // Each link serves its own file
  expect(Buffer.compare(await download(page, "small_pdf.pdf"), first.buffer)).toBe(0);
  expect(Buffer.compare(await download(page, "small_pdf (2).pdf"), second.buffer)).toBe(0);
  expect(Buffer.compare(await download(page, "small_pdf (3).pdf"), third.buffer)).toBe(0);

  // Storage itself refuses to replace an existing file
  const overwrite = await admin.storage.from("artifacts").upload(rows[0].storagePath, Buffer.from("x"), { upsert: false });
  expect(overwrite.error).not.toBeNull();
  expect(Buffer.compare(await download(page, "small_pdf.pdf"), first.buffer)).toBe(0);

  // Removing one leaves the others and their files alone
  await page.getByRole("button", { name: "Remove small_pdf (2).pdf" }).click();
  await expect(page.getByRole("link", { name: "small_pdf (2).pdf", exact: true })).toHaveCount(0);
  expect((await admin.storage.from("artifacts").download(rows[1].storagePath)).data).toBeNull();
  for (const [index, file] of [[0, first], [2, third]] as const) {
    const stored = (await admin.storage.from("artifacts").download(rows[index].storagePath)).data;
    expect(Buffer.compare(Buffer.from(await stored!.arrayBuffer()), file.buffer)).toBe(0);
  }
  expect(Buffer.compare(await download(page, "small_pdf.pdf"), first.buffer)).toBe(0);

  // The freed number is used again
  await uploadAs(page, pdf("small_pdf.pdf", "fifth upload"), "small_pdf (2).pdf");
});

test("gives simultaneous uploads of the same name different names", async ({ browser }) => {
  const { context, page } = await account(browser, "together");
  const submissionId = await createSubmission(page, "Simultaneous");
  const pages = [page, await context.newPage(), await context.newPage()];
  for (const [i, p] of pages.entries()) {
    await p.goto(`/submissions/${submissionId}`);
    await p.locator("input[type=file]").setInputFiles(pdf("plan.pdf", `copy ${i}`));
  }
  await Promise.all(pages.map((p) => p.getByRole("button", { name: /upload/i }).click()));
  await expect.poll(() => db.artifact.count({ where: { submissionId } })).toBe(3);

  const names = (await db.artifact.findMany({ where: { submissionId } })).map((r) => r.fileName).sort();
  expect(names).toEqual(["plan (2).pdf", "plan (3).pdf", "plan.pdf"]);
});
