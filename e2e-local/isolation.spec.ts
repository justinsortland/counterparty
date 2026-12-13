import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
import { account, admin, createSubmission, db, upload } from "./support";

const note = { name: "Private notes.txt", mimeType: "text/plain", buffer: Buffer.from("private") };
const setHidden = (page: Page, name: string, from: string, to: string) =>
  page.locator(`input[name="${name}"][value="${from}"]`).evaluateAll((inputs, value) => {
    for (const input of inputs as HTMLInputElement[]) input.value = value;
  }, to);

test("keeps one workspace's submissions and files away from another user", async ({ browser }) => {
  const alice = await account(browser, "alice");
  const aliceId = await createSubmission(alice.page, "Alice private project");
  await upload(alice.page, note);
  const aliceFile = await db.artifact.findFirstOrThrow({ where: { submissionId: aliceId } });

  const bob = await account(browser, "bob");
  const bobId = await createSubmission(bob.page, "Bob project");
  await upload(bob.page, { ...note, name: "Bob notes.txt" });
  const bobFile = await db.artifact.findFirstOrThrow({ where: { submissionId: bobId } });

  await test.step("pages", async () => {
    for (const path of ["", "/edit", "/compare", "/report"]) {
      await bob.page.goto(`/submissions/${aliceId}${path}`);
      await bob.page.waitForLoadState("networkidle");
      const content = await bob.page.content();
      expect(content).not.toContain("Alice private project");
      expect(content).not.toContain(note.name);
    }
    for (const path of ["/dashboard", "/submissions", "/submissions?q=Alice"]) {
      await bob.page.goto(path);
      await expect(bob.page.getByText("Alice private project")).toHaveCount(0);
    }
  });

  // Bob submits his own forms with Alice's ids in place of his
  await test.step("upload", async () => {
    await bob.page.goto(`/submissions/${bobId}`);
    await setHidden(bob.page, "submissionId", bobId, aliceId);
    await bob.page.locator("input[type=file]").setInputFiles({ ...note, name: "planted.txt" });
    await bob.page.getByRole("button", { name: /upload/i }).click();
    await bob.page.waitForURL("/submissions");
    expect(await db.artifact.count({ where: { submissionId: aliceId } })).toBe(1);
  });

  await test.step("label a file", async () => {
    await bob.page.goto(`/submissions/${bobId}`);
    await setHidden(bob.page, "artifactId", bobFile.id, aliceFile.id);
    await bob.page.getByLabel("Document type for Bob notes.txt").selectOption({ index: 1 });
    await bob.page.waitForLoadState("networkidle");
    expect((await db.artifact.findUniqueOrThrow({ where: { id: aliceFile.id } })).documentLabel).toBeNull();
  });

  await test.step("remove a file", async () => {
    await bob.page.goto(`/submissions/${bobId}`);
    await setHidden(bob.page, "artifactId", bobFile.id, aliceFile.id);
    await bob.page.getByRole("button", { name: "Remove Bob notes.txt" }).click();
    await bob.page.waitForLoadState("networkidle");
    expect(await db.artifact.count({ where: { id: aliceFile.id } })).toBe(1);
    expect((await admin.storage.from("artifacts").download(aliceFile.storagePath)).data).not.toBeNull();
  });

  await test.step("request a review", async () => {
    await bob.page.goto(`/submissions/${bobId}`);
    await setHidden(bob.page, "submissionId", bobId, aliceId);
    await bob.page.getByRole("button", { name: /request review/i }).click();
    await bob.page.waitForLoadState("networkidle");
    expect(await db.reviewJob.count({ where: { submissionId: aliceId } })).toBe(0);
  });

  await test.step("edit", async () => {
    await bob.page.goto(`/submissions/${bobId}/edit`);
    await setHidden(bob.page, "submissionId", bobId, aliceId);
    await bob.page.getByLabel(/^Title/).fill("Taken over");
    await bob.page.locator("main form button[type=submit]").last().click();
    await bob.page.waitForLoadState("networkidle");
    expect((await db.submission.findUniqueOrThrow({ where: { id: aliceId } })).title).toBe("Alice private project");
  });
});
