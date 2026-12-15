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

// Rewrites Bob's own ids to Alice's in the body of every request his page
// sends, and keeps each forged response for inspection.
async function forge(page: Page, swaps: Record<string, string>) {
  const responses: string[] = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const body = request.postData();
    if (request.method() !== "POST" || !body || !Object.keys(swaps).some((from) => body.includes(from))) return route.continue();
    const forged = Object.entries(swaps).reduce((text, [from, to]) => text.split(from).join(to), body);
    const response = await route.fetch({ postData: forged });
    responses.push(await response.text());
    await route.fulfill({ response });
  });
  return {
    responses,
    sent: async (count: number) => {
      await expect.poll(() => responses.length).toBeGreaterThanOrEqual(count);
      await page.waitForLoadState("networkidle");
    },
    stop: () => page.unrouteAll({ behavior: "wait" }),
  };
}

const CONFIRMABLE = "us-ca-los-angeles-county";

async function workspaceSnapshot(workspaceId: string) {
  return {
    submissions: await db.submission.findMany({
      where: { workspaceId },
      orderBy: { id: "asc" },
      select: { id: true, title: true, address: true, status: true, resolutionStatus: true, updatedAt: true },
    }),
    artifacts: await db.artifact.findMany({ where: { workspaceId }, orderBy: { id: "asc" }, select: { id: true, documentLabel: true, storagePath: true } }),
    templates: await db.submissionTemplate.findMany({ where: { workspaceId }, orderBy: { id: "asc" } }),
    jobs: await db.reviewJob.findMany({ where: { submission: { workspaceId } }, orderBy: { id: "asc" }, select: { id: true, status: true } }),
    files: (
      await db.$queryRaw<{ name: string }[]>`
        SELECT name FROM storage.objects WHERE bucket_id = 'artifacts' AND starts_with(name, ${`${workspaceId}/`}) ORDER BY name`
    ).map((f) => f.name),
  };
}

test("refuses forged ids in every other action, and starts nothing for them", async ({ browser }) => {
  const alice = await account(browser, "alice-forged");
  const aliceId = await createSubmission(alice.page, "Alice forged-target project");
  await upload(alice.page, note);
  const bob = await account(browser, "bob-forger");
  const bobId = await createSubmission(bob.page, "Bob own project");
  await upload(bob.page, { ...note, name: "Bob notes.txt" });

  const [aliceWs, bobWs] = await Promise.all(
    [aliceId, bobId].map(async (id) => (await db.submission.findUniqueOrThrow({ where: { id } })).workspaceId)
  );
  for (const id of [aliceId, bobId]) {
    await db.submission.update({ where: { id }, data: { resolutionStatus: "RESOLVED", resolvedJurisdictionId: CONFIRMABLE } });
  }
  await db.submission.update({ where: { id: aliceId }, data: { address: "9 Alice Lane, Los Angeles, CA" } });
  const template = (workspaceId: string, name: string) =>
    db.submissionTemplate.create({
      data: { workspaceId, name, permitType: "BUILDING", projectType: "ADU", address: `${name} address`, jurisdiction: "Los Angeles, CA", scopeOfWork: "Scope" },
    });
  const aliceTemplate = await template(aliceWs, "Alice private template");
  const bobTemplate = await template(bobWs, "Bob template");
  const job = (submissionId: string) => db.reviewJob.create({ data: { submissionId, idempotencyKey: `isolation:${submissionId}` } });
  const aliceJob = await job(aliceId);
  const bobJob = await job(bobId);
  // No worker runs here. Removed afterwards so a later test's workers don't pick them up.
  try {
    const [aliceFile, bobFile] = await Promise.all([aliceId, bobId].map((submissionId) => db.artifact.findFirstOrThrow({ where: { submissionId } })));

    const aliceBefore = await workspaceSnapshot(aliceWs);
    const bobBefore = await workspaceSnapshot(bobWs);
    const swaps = { [bobId]: aliceId, [bobTemplate.id]: aliceTemplate.id, [bobJob.id]: aliceJob.id };

    await test.step("review status", async () => {
      await bob.page.goto(`/submissions/${bobId}`);
      const forged = await forge(bob.page, swaps);
      await forged.sent(1);
      await forged.stop();
      for (const body of forged.responses) {
        expect(body).not.toContain(aliceJob.id);
        expect(body).not.toContain("QUEUED");
      }
    });

    await test.step("confirm the authority", async () => {
      await bob.page.goto(`/submissions/${bobId}`);
      const forged = await forge(bob.page, swaps);
      await bob.page.getByRole("button", { name: "Confirm authority" }).click();
      await forged.sent(1);
      await forged.stop();
    });

    await test.step("save as a template", async () => {
      await bob.page.goto(`/submissions/${bobId}`);
      const forged = await forge(bob.page, swaps);
      await bob.page.getByRole("button", { name: "Save as template" }).click();
      await forged.sent(1);
      await forged.stop();
    });

    for (const [name, act] of [
      ["duplicate", (page: Page) => page.getByRole("button", { name: "Duplicate" }).click()],
      ["delete", (page: Page) => page.getByRole("button", { name: "Delete", exact: true }).click()],
      [
        "delete several",
        async (page: Page) => {
          await page.getByLabel("Select Bob own project").check();
          await page.getByRole("button", { name: "Delete 1 submission" }).click();
        },
      ],
    ] as const) {
      await test.step(`${name} a submission`, async () => {
        await bob.page.goto("/submissions");
        const forged = await forge(bob.page, swaps);
        await act(bob.page);
        await forged.sent(1);
        await forged.stop();
      });
    }

    await test.step("templates", async () => {
      await bob.page.goto(`/submissions/templates/${aliceTemplate.id}/edit`);
      expect(await bob.page.content()).not.toContain("Alice private template");
      await bob.page.goto(`/submissions/new?template=${aliceTemplate.id}`);
      expect(await bob.page.content()).not.toContain("Alice private template address");

      for (const act of [
        (page: Page) => page.getByRole("button", { name: "Duplicate" }).click(),
        (page: Page) => page.getByRole("button", { name: "Delete", exact: true }).click(),
        async (page: Page) => {
          await page.getByLabel("Select Bob template").check();
          await page.getByRole("button", { name: "Delete 1 template" }).click();
        },
      ]) {
        await bob.page.goto("/submissions/templates");
        const forged = await forge(bob.page, swaps);
        await act(bob.page);
        await forged.sent(1);
        await forged.stop();
      }

      await bob.page.goto(`/submissions/templates/${bobTemplate.id}/edit`);
      const forged = await forge(bob.page, swaps);
      await bob.page.getByLabel(/name/i).first().fill("Taken over");
      await bob.page.locator("main form button[type=submit]").last().click();
      await forged.sent(1);
      await forged.stop();
    });

    await test.step("signed download links", async () => {
      await bob.page.goto(`/submissions/${bobId}`);
      const content = await bob.page.content();
      expect(content).not.toContain(aliceFile.storagePath);
      const href = await bob.page.locator('a[href*="/object/sign/"]').first().getAttribute("href");
      expect(href).toContain(encodeURI(bobFile.storagePath).split("/").pop()!);
      const own = await fetch(href!);
      expect(own.ok).toBe(true);
      const swapped = href!.replace(/\/object\/sign\/artifacts\/[^?]+/, `/object/sign/artifacts/${aliceFile.storagePath}`);
      const stolen = await fetch(swapped);
      expect(stolen.ok).toBe(false);
    });

    // Nothing of Alice's changed, nothing was copied into Bob's workspace, no
    // file was removed or added, and no review job was queued for either.
    expect(await workspaceSnapshot(aliceWs)).toEqual(aliceBefore);
    expect(await workspaceSnapshot(bobWs)).toEqual(bobBefore);
    expect((await admin.storage.from("artifacts").download(aliceFile.storagePath)).data).not.toBeNull();
  } finally {
    await db.reviewJob.deleteMany({ where: { id: { in: [aliceJob.id, bobJob.id] } } });
  }
});
