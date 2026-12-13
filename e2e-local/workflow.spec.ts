import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { buildTextPdf } from "../lib/documents/__tests__/pdf-fixtures";
import { account, admin, createSubmission, db, startWorker, upload, visitor } from "./support";

const PDF_TEXT = "Rear setback to property line is 4 ft 6 in as dimensioned on the site plan";
const sitePlan = () => ({
  name: "Site plan.pdf",
  mimeType: "application/pdf",
  buffer: Buffer.from(buildTextPdf([PDF_TEXT])),
});

test.afterAll(() => {
  // The address lookup is the only outside service these flows should try to reach
  const hosts = new Set(readFileSync(process.env.BLOCKED_HOSTS_LOG!, "utf8").split("\n").filter(Boolean));
  expect([...hosts].filter((host) => host !== "geocoding.geo.census.gov")).toEqual([]);
});

test("stores files privately, serves them by signed link, and deletes them", async ({ browser, request }) => {
  const { page } = await account(browser, "files");
  const submissionId = await createSubmission(page, "Files");
  const file = sitePlan();
  await upload(page, file);

  const artifact = await db.artifact.findFirstOrThrow({ where: { submissionId } });
  const link = (await page.getByRole("link", { name: file.name }).getAttribute("href"))!;
  const download = await request.get(link);
  expect(Buffer.compare(await download.body(), file.buffer)).toBe(0);

  const unsigned = link.split("?")[0];
  expect((await request.get(unsigned)).ok()).toBe(false);
  expect((await request.get(unsigned.replace("/sign/", "/public/"))).ok()).toBe(false);
  expect((await visitor().storage.from("artifacts").download(artifact.storagePath)).data).toBeNull();
  expect((await visitor().storage.from("artifacts").upload("anonymous.txt", "x")).error).not.toBeNull();

  await page.getByRole("button", { name: `Remove ${file.name}` }).click();
  await expect(page.getByText("No files attached yet.")).toBeVisible();
  expect(await db.artifact.count({ where: { submissionId } })).toBe(0);
  expect((await admin.storage.from("artifacts").download(artifact.storagePath)).data).toBeNull();
});

test("reviews a submission twice, then compares, reports, and deletes it", async ({ browser }) => {
  const { page } = await account(browser, "review");
  const submissionId = await createSubmission(page, "Reviewed ADU");
  await upload(page, sitePlan());
  const label = page.getByLabel("Document type for Site plan.pdf");
  const documentType = (await label.locator("option").nth(1).textContent())!;
  await label.selectOption(documentType);
  await expect.poll(async () => (await db.artifact.findFirst({ where: { submissionId } }))?.documentLabel).toBe(documentType);

  const stopWorker = await startWorker();
  for (const revision of [1, 2]) {
    await page.getByRole("button", { name: /request review/i }).click();
    // The page finds the result by polling, without a reload
    await expect(page.getByText(`Revision ${revision} ·`)).toBeVisible({ timeout: 60_000 });
  }
  const { code, output } = await stopWorker();
  expect(code).toBe(0);
  expect(output).toContain("mock mode enabled");
  expect(output).not.toContain("real mode");

  const extraction = await db.artifactExtraction.findFirstOrThrow({ where: { artifact: { submissionId } } });
  expect(extraction.status).toBe("SUCCEEDED");
  expect(JSON.stringify(extraction.pages)).toContain("4 ft 6 in");

  await page.getByRole("link", { name: "See what changed" }).click();
  await expect(page.getByText("Still open (").first()).toBeVisible();
  await page.goto(`/submissions/${submissionId}/report`);
  await expect(page.getByText("Permit Review Report")).toBeVisible();

  const { storagePath } = await db.artifact.findFirstOrThrow({ where: { submissionId } });
  await page.goto("/submissions");
  await page.getByLabel("Select all").check();
  await page.getByRole("button", { name: "Delete 1 submission" }).click();
  await expect(page.getByText("No submissions yet")).toBeVisible();
  expect(await db.submission.count({ where: { id: submissionId } })).toBe(0);
  expect(await db.review.count({ where: { submissionId } })).toBe(0);
  expect((await admin.storage.from("artifacts").download(storagePath)).data).toBeNull();
});

test("deletes a reviewed submission from its row in the list", async ({ browser }) => {
  const { page } = await account(browser, "delete");
  const submissionId = await createSubmission(page, "One to delete");
  await db.reviewJob.create({ data: { submissionId, idempotencyKey: `${submissionId}-done`, status: "SUCCEEDED" } });
  await page.goto("/submissions");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByText("No submissions yet")).toBeVisible();
  expect(await db.submission.count({ where: { id: submissionId } })).toBe(0);
});

test("never gives one job to two workers", async ({ browser }) => {
  const { page } = await account(browser, "workers");
  const submissionId = await createSubmission(page, "Busy queue");
  const count = 12;
  await db.reviewJob.createMany({
    data: Array.from({ length: count }, (_, i) => ({ submissionId, idempotencyKey: `${submissionId}-${i}` })),
  });

  const stops = await Promise.all([startWorker(), startWorker()]);
  await expect.poll(() => db.reviewJob.count({ where: { submissionId, status: "SUCCEEDED" } }), { timeout: 60_000 }).toBe(count);
  const outputs = (await Promise.all(stops.map((stop) => stop()))).map((worker) => worker.output);

  const claims = outputs.map((output) => [...output.matchAll(/claimed job (\S+)/g)].map((match) => match[1]));
  expect(claims.every((ids) => ids.length > 0)).toBe(true);
  expect(claims.flat()).toHaveLength(count);
  expect(new Set(claims.flat()).size).toBe(count);
  const jobs = await db.reviewJob.findMany({ where: { submissionId } });
  expect(jobs.every((job) => job.attempts === 1)).toBe(true);
  const revisions = (await db.review.findMany({ where: { submissionId } })).map((r) => r.revisionNumber);
  expect(revisions.sort((a, b) => a - b)).toEqual(Array.from({ length: count }, (_, i) => i + 1));
});
