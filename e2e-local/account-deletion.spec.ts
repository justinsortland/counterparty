import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import type { Browser, Page } from "@playwright/test";
import {
  PASSWORD,
  account,
  admin,
  clearFaults,
  createSubmission,
  db,
  emailLink,
  fakeAnthropic,
  filesIn,
  newEmail,
  reviewMessage,
  setFaults,
  signIn,
  startWorker,
  upload,
  visitor,
} from "./support";

// Account deletion against the local stack, the real worker, and faults
// injected into Supabase calls by e2e-local/faults.mjs. In-between states are
// set up directly in the database, as a crash at that point would leave them.

const pdf = (name = "plan.pdf") => ({ name, mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4\n%%EOF\n") });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

test.afterEach(() => clearFaults());

async function workspaceOf(userId: string) {
  return (await db.workspaceMember.findFirstOrThrow({ where: { userId }, orderBy: { createdAt: "asc" } })).workspaceId;
}

// Every kind of row an account can have, plus one uploaded file
async function seed(page: Page, userId: string) {
  const workspaceId = await workspaceOf(userId);
  const submissionId = await createSubmission(page, "To be deleted");
  await upload(page, pdf());
  const artifact = await db.artifact.findFirstOrThrow({ where: { submissionId } });
  await db.artifactExtraction.create({
    data: { artifactId: artifact.id, status: "UNAVAILABLE", parserName: "test", parserVersion: "1", unavailableReason: "PARSE_FAILED", extractedAt: new Date() },
  });
  await db.submissionApplicabilityFact.create({ data: { submissionId, factKey: "coastal-zone", factValue: "OUTSIDE", source: "test" } });
  await db.submissionTemplate.create({
    data: { workspaceId, name: "Template", permitType: "BUILDING", projectType: "ADU", address: "1 Test Way", jurisdiction: "Nowhere, CA", scopeOfWork: "Scope" },
  });
  await db.review.create({
    data: {
      workspaceId,
      submissionId,
      revisionNumber: 1,
      snapshotTitle: "To be deleted",
      snapshotScopeOfWork: "Scope",
      snapshotJurisdiction: "Nowhere, CA",
      snapshotPermitType: "BUILDING",
      snapshotProjectType: "ADU",
      modelVersion: "test",
      promptVersion: "test",
      rawPayload: {},
      verdict: "CONDITIONAL",
      summary: "Summary",
      issues: { create: { severity: "MAJOR", category: "Test", description: "Issue" } },
      rulePacks: { create: { rulePackId: "test-pack", rulePackVersion: "1", layer: "STATE", position: 0 } },
    },
  });
  await db.reviewJob.create({ data: { submissionId, status: "FAILED", idempotencyKey: randomUUID() } });
  return { workspaceId, submissionId };
}

async function snapshot(userId: string, workspaceId: string) {
  const submission = { workspaceId };
  return {
    user: await db.user.findUnique({ where: { id: userId }, select: { email: true, name: true } }),
    auth: Boolean((await admin.auth.admin.getUserById(userId)).data.user),
    workspace: await db.workspace.findUnique({ where: { id: workspaceId }, select: { name: true } }),
    members: await db.workspaceMember.count({ where: { workspaceId } }),
    submissions: await db.submission.count({ where: submission }),
    artifacts: await db.artifact.count({ where: { workspaceId } }),
    extractions: await db.artifactExtraction.count({ where: { artifact: { workspaceId } } }),
    reviews: await db.review.count({ where: { workspaceId } }),
    issues: await db.reviewIssue.count({ where: { review: { workspaceId } } }),
    rulePacks: await db.reviewRulePack.count({ where: { review: { workspaceId } } }),
    facts: await db.submissionApplicabilityFact.count({ where: { submission } }),
    templates: await db.submissionTemplate.count({ where: { workspaceId } }),
    jobs: await db.reviewJob.count({ where: { submission } }),
    files: await filesIn(workspaceId),
  };
}

const EMPTY = {
  user: null,
  auth: false,
  workspace: null,
  members: 0,
  submissions: 0,
  artifacts: 0,
  extractions: 0,
  reviews: 0,
  issues: 0,
  rulePacks: 0,
  facts: 0,
  templates: 0,
  jobs: 0,
  files: [],
};

async function openDangerZone(page: Page) {
  await page.goto("/settings");
  await page.getByRole("button", { name: "Delete account" }).click();
}

async function requestDeletion(page: Page, email: string, password = PASSWORD) {
  await openDangerZone(page);
  await page.getByLabel("Current password").fill(password);
  await page.getByLabel("Type your email address to confirm").fill(email);
  await page.getByRole("button", { name: "Delete my account permanently" }).click();
}

async function deleteThroughSettings(page: Page, userId: string, email: string) {
  await requestDeletion(page, email);
  await expect(page).toHaveURL(/\/account-deleted\?id=/);
  return (await db.accountDeletion.findUniqueOrThrow({ where: { userId } })).id;
}

// The state the request leaves before any step has run, as if every step had
// failed so far
async function recordDirectly(userId: string, data: { nextAttemptAt?: Date; requestedAt?: Date } = {}) {
  const members = await db.workspaceMember.findMany({ where: { userId } });
  const owned: string[] = [];
  for (const { workspaceId } of members) {
    if ((await db.workspaceMember.count({ where: { workspaceId, NOT: { userId } } })) === 0) owned.push(workspaceId);
  }
  const id = randomUUID();
  await db.$transaction([
    db.accountDeletion.create({ data: { id, userId, workspaceIds: owned, ...data } }),
    db.user.update({ where: { id: userId }, data: { email: `${userId}@deleted.invalid`, name: null } }),
  ]);
  return id;
}

const deletion = (id: string) => db.accountDeletion.findUnique({ where: { id } });

// Makes the next sweep pick it up; `final` also moves it past the 15-minute wait
async function due(id: string, { final = false } = {}) {
  const current = await db.accountDeletion.findUniqueOrThrow({ where: { id } });
  await db.accountDeletion.update({
    where: { id },
    data: {
      nextAttemptAt: new Date(),
      ...(final && { requestedAt: ago(20), ...(current.dataDeletedAt && { dataDeletedAt: ago(20) }) }),
    },
  });
}

// Starts a worker, waits until it has finished one more attempt at this
// deletion (or removed it), and stops it again.
async function workerRun(id: string, env: Record<string, string> = {}) {
  const before = (await deletion(id))?.attempts ?? 0;
  const stop = await startWorker(env);
  const finished = expect
    .poll(async () => {
      const d = await deletion(id);
      return !d || (d.attempts > before && d.claimToken === null);
    }, { timeout: 45_000 })
    .toBe(true);
  await finished.finally(() => {});
  const { code, output } = await stop();
  await finished;
  expect(code).toBe(0);
  return output;
}

async function finish(id: string) {
  for (let i = 0; i < 3 && !(await deletion(id))?.completedAt; i++) {
    await due(id, { final: true });
    await workerRun(id);
  }
  expect((await deletion(id))?.completedAt).toBeInstanceOf(Date);
}

async function freshSession(browser: Browser, email: string) {
  const page = await (await browser.newContext()).newPage();
  await signIn(page, email);
  await expect(page).toHaveURL("/dashboard");
  return page;
}

// ---------------------------------------------------------------------------
// The request
// ---------------------------------------------------------------------------

test.describe("the request", () => {
  test("the Danger Zone explains what is deleted, opens on demand, and Cancel clears it", async ({ browser }) => {
    const { page } = await account(browser, "dz-ui");
    await page.goto("/settings");
    const zone = page.getByRole("region", { name: "Danger zone" });
    await expect(zone).toContainText("permanent and can't be undone");
    await expect(zone).toContainText("submission, uploaded file, extracted document text, review, issue, and template");
    await expect(zone).toContainText("Anthropic");
    await expect(zone).not.toContainText(/minute|hour|day/);
    await expect(page.getByLabel("Type your email address to confirm")).toHaveCount(0);

    await page.getByRole("button", { name: "Delete account" }).click();
    await page.getByLabel("Current password").fill("typed-secret");
    await page.getByLabel("Type your email address to confirm").fill("typed");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Delete account" })).toBeFocused();
    await page.getByRole("button", { name: "Delete account" }).click();
    await expect(page.getByLabel("Current password")).toHaveValue("");
    await expect(page.getByLabel("Type your email address to confirm")).toHaveValue("");
    await expect(page.getByRole("button", { name: "Delete my account permanently" })).toHaveClass(/destructive/);

    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("a wrong password or a mistyped email changes nothing", async ({ browser }) => {
    const { page, id, email } = await account(browser, "dz-wrong");
    const before = await snapshot(id, await workspaceOf(id));

    await requestDeletion(page, email, "not-the-current-password");
    await expect(page.getByText("Your current password is incorrect.")).toBeVisible();

    await page.getByLabel("Current password").fill(PASSWORD);
    const confirm = page.getByLabel("Type your email address to confirm");
    const submit = page.getByRole("button", { name: "Delete my account permanently" });
    for (const typed of ["", email.slice(0, -1), `${email}x`, "someone@example.test"]) {
      await confirm.fill(typed);
      await expect(submit).toBeDisabled();
    }
    await confirm.fill(`  ${email.toUpperCase()}  `);
    await expect(submit).toBeEnabled();

    expect(await db.accountDeletion.count({ where: { userId: id } })).toBe(0);
    expect(await snapshot(id, await workspaceOf(id))).toEqual(before);
  });

  test("changes nothing when Auth or Storage is another project or can't be reached", async ({ browser }) => {
    const { page, id, email } = await account(browser, "dz-config");
    await seed(page, id);
    const workspaceId = await workspaceOf(id);
    const before = await snapshot(id, workspaceId);

    const cases = [
      [{ auth: "other-project" }, "isn't available right now. Nothing was changed."],
      [{ storage: "other-project" }, "isn't available right now. Nothing was changed."],
      [{ auth: "unavailable" }, "couldn't reach our account service. Nothing was changed."],
      [{ storage: "unavailable" }, "couldn't reach our account service. Nothing was changed."],
    ] as const;
    for (const [faults, message] of cases) {
      setFaults(faults);
      await requestDeletion(page, email);
      await expect(page.getByText(message)).toBeVisible();
      clearFaults();
      expect(await db.accountDeletion.count({ where: { userId: id } })).toBe(0);
      expect(await snapshot(id, workspaceId)).toEqual(before);
    }
  });

  test("an owner of a workspace other people belong to is refused", async ({ browser }) => {
    const bob = await account(browser, "dz-owner");
    const alice = await account(browser, "dz-owner-member");
    const workspaceId = await workspaceOf(bob.id);
    await db.workspaceMember.create({ data: { workspaceId, userId: alice.id, role: "MEMBER" } });
    const before = await snapshot(bob.id, workspaceId);

    await requestDeletion(bob.page, bob.email);
    await expect(bob.page.getByText("You own a workspace that other people belong to")).toBeVisible();
    expect(await db.accountDeletion.count({ where: { userId: bob.id } })).toBe(0);
    expect(await snapshot(bob.id, workspaceId)).toEqual(before);
  });
});

// ---------------------------------------------------------------------------
// A full deletion
// ---------------------------------------------------------------------------

test("deletes everything of one account and nothing of anyone else's, then reports, completes, and purges", async ({ browser }) => {
  const alice = await account(browser, "del-main");
  const bob = await account(browser, "del-other");
  const carol = await account(browser, "del-other-2");
  const { workspaceId } = await seed(alice.page, alice.id);
  const others = [
    { ...bob, workspaceId: (await seed(bob.page, bob.id)).workspaceId },
    { ...carol, workspaceId: (await seed(carol.page, carol.id)).workspaceId },
  ];
  const othersBefore = await Promise.all(others.map((o) => snapshot(o.id, o.workspaceId)));
  expect(othersBefore.every((o) => o.files.length === 1 && o.reviews === 1)).toBe(true);
  const storedFile = (await filesIn(workspaceId))[0];

  const secondDevice = await freshSession(browser, alice.email);
  const tokens = visitor();
  const { data: signedIn } = await tokens.auth.signInWithPassword({ email: alice.email, password: PASSWORD });

  const id = await deleteThroughSettings(alice.page, alice.id, alice.email);
  await expect(alice.page.getByRole("heading", { name: "Deletion in progress" })).toBeVisible();

  expect(await snapshot(alice.id, workspaceId)).toEqual(EMPTY);
  expect((await admin.storage.from("artifacts").download(storedFile)).data).toBeNull();
  expect((await admin.storage.from("artifacts").list(workspaceId)).data).toEqual([]);
  const pending = await deletion(id);
  expect(pending).toMatchObject({ userId: alice.id, workspaceIds: [workspaceId], completedAt: null, lastError: null });
  expect(pending?.authDeletedAt && pending.dataDeletedAt && pending.filesClearedAt).toBeTruthy();
  expect(await Promise.all(others.map((o) => snapshot(o.id, o.workspaceId)))).toEqual(othersBefore);

  // Signed out everywhere: this browser, another device, and raw tokens
  await alice.page.goto("/dashboard");
  await expect(alice.page).toHaveURL("/login");
  await secondDevice.goto("/submissions");
  await expect(secondDevice).toHaveURL("/login");
  expect((await visitor().auth.getUser(signedIn.session!.access_token)).error?.status).toBe(403);
  expect((await visitor().auth.refreshSession({ refresh_token: signedIn.session!.refresh_token })).data.session).toBeNull();
  await signIn(secondDevice, alice.email);
  await expect(secondDevice.getByText("Incorrect email or password.")).toBeVisible();

  await finish(id);
  await alice.page.goto(`/account-deleted?id=${id}`);
  await expect(alice.page.getByRole("heading", { name: "Account deleted" })).toBeVisible();

  // A Storage call still running somewhere wrote a file after completion. The
  // reconciliation before purging finds it.
  await admin.storage.from("artifacts").upload(`${workspaceId}/late/after-completion.pdf`, pdf().buffer, { contentType: "application/pdf" });
  await db.accountDeletion.update({ where: { id }, data: { completedAt: ago(31 * 24 * 60) } });
  const output = await workerRun(id);
  expect(output).toContain(`${id} reconciliation removed 1 file(s)`);
  expect(await deletion(id)).toBeNull();
  expect(await filesIn(workspaceId)).toEqual([]);
  await alice.page.goto(`/account-deleted?id=${id}`);
  await expect(alice.page.getByRole("heading", { name: "No deletion found" })).toBeVisible();

  expect(await Promise.all(others.map((o) => snapshot(o.id, o.workspaceId)))).toEqual(othersBefore);
  for (const other of others) {
    const page = await freshSession(browser, other.email);
    await page.goto("/submissions");
    await expect(page.getByText("To be deleted")).toBeVisible();
  }
});

test("signs this browser out even when Supabase can delete nothing and refuses the sign-out", async ({ browser }) => {
  const { page, context, id, email } = await account(browser, "del-logout");
  const { workspaceId } = await seed(page, id);
  await openDangerZone(page);
  setFaults({ auth: "delete-unavailable", logout: "network" });
  const deletionId = await deleteThroughSettings(page, id, email);
  expect((await context.cookies()).filter((c) => /-auth-token/.test(c.name))).toEqual([]);
  await page.goto("/submissions");
  await expect(page).toHaveURL("/login");
  expect((await deletion(deletionId))?.authDeletedAt).toBeNull();

  clearFaults();
  await due(deletionId);
  await workerRun(deletionId);
  expect(await snapshot(id, workspaceId)).toEqual(EMPTY);
});

test("a member's deletion leaves the shared workspace and its data", async ({ browser }) => {
  const bob = await account(browser, "shared-owner");
  const alice = await account(browser, "shared-member");
  const bobs = (await seed(bob.page, bob.id)).workspaceId;
  const alices = await workspaceOf(alice.id);
  // Joined later, so Alice's own workspace stays her first
  await db.workspaceMember.create({ data: { workspaceId: bobs, userId: alice.id, role: "MEMBER" } });
  const before = await snapshot(bob.id, bobs);

  const id = await deleteThroughSettings(alice.page, alice.id, alice.email);
  expect((await deletion(id))?.workspaceIds).toEqual([alices]);
  expect(await snapshot(alice.id, alices)).toEqual(EMPTY);
  expect(await snapshot(bob.id, bobs)).toEqual({ ...before, members: 1 });
  expect(await db.workspaceMember.count({ where: { userId: alice.id } })).toBe(0);
});

// ---------------------------------------------------------------------------
// While a deletion is pending and the Auth account still exists
// ---------------------------------------------------------------------------

test.describe("an account pending deletion", () => {
  test("every page sends it to the status page, and nothing is recreated", async ({ browser }) => {
    const { page, id } = await account(browser, "pend-pages");
    const { submissionId } = await seed(page, id);
    const deletionId = await recordDirectly(id, { nextAttemptAt: ago(-60) });

    for (const path of ["/dashboard", "/submissions", "/submissions/new", `/submissions/${submissionId}`, `/submissions/${submissionId}/edit`,
      `/submissions/${submissionId}/report`, "/submissions/templates", "/settings", "/"]) {
      await page.goto(path);
      await expect(page, path).toHaveURL(`/account-deleted?id=${deletionId}`);
    }
    await expect(page.getByRole("heading", { name: "Deletion requested" })).toBeVisible();

    // As if the database step had run but the Auth account remained
    await db.workspaceMember.deleteMany({ where: { userId: id } });
    await db.user.delete({ where: { id } });
    await Promise.all(Array.from({ length: 5 }, async () => (await page.context().newPage()).goto("/dashboard")));
    expect(await db.user.count({ where: { id } })).toBe(0);
    expect(await db.workspaceMember.count({ where: { userId: id } })).toBe(0);
  });

  test("forms left open in old tabs change nothing", async ({ browser }) => {
    const { page, id, context } = await account(browser, "pend-tabs");
    const { workspaceId, submissionId } = await seed(page, id);
    const tab = async (path: string) => {
      const opened = await context.newPage();
      await opened.goto(path);
      return opened;
    };

    const newSubmission = await tab("/submissions/new");
    await newSubmission.getByLabel(/^Title/).fill("Written after the request");
    await newSubmission.getByLabel(/Property Address/).fill("1 Test Way, Nowhere, CA");
    await newSubmission.getByLabel(/Jurisdiction/).fill("Nowhere, CA");
    await newSubmission.getByLabel(/Permit Type/).selectOption("BUILDING");
    await newSubmission.getByLabel(/Project Type/).selectOption("ADU");
    await newSubmission.getByLabel(/Scope of Work/).fill("Build a detached unit with a kitchen and bathroom in the rear yard.");
    const uploads = await tab(`/submissions/${submissionId}`);
    await uploads.locator("input[type=file]").setInputFiles(pdf("late.pdf"));
    const reviews = await tab(`/submissions/${submissionId}`);
    const names = await tab("/settings");
    await names.getByLabel("Display name").fill("Written back");
    const renames = await tab("/settings");
    await renames.getByLabel("Workspace name").fill("Renamed after the request");

    const deletionId = await recordDirectly(id, { nextAttemptAt: ago(-60) });
    const before = await snapshot(id, workspaceId);
    const status = `/account-deleted?id=${deletionId}`;

    await newSubmission.locator("main form button[type=submit]").last().click();
    await expect(newSubmission).toHaveURL(status);
    await uploads.getByRole("button", { name: /upload/i }).click();
    await expect(uploads).toHaveURL(status);
    await reviews.getByRole("button", { name: /request review/i }).click();
    await expect(reviews).toHaveURL(/account-deleted|review_error/);
    await names.getByRole("button", { name: "Save" }).first().click();
    await expect(names).toHaveURL(status);
    await renames.getByRole("button", { name: "Save" }).nth(1).click();
    await expect(renames).toHaveURL(status);

    expect(await snapshot(id, workspaceId)).toEqual(before);
    expect(before.user).toEqual({ email: `${id}@deleted.invalid`, name: null });
    expect(before.workspace?.name).not.toBe("Renamed after the request");
  });

  test("an email change link opened while pending doesn't bring the address back", async ({ browser }) => {
    const { page, id, email } = await account(browser, "pend-email");
    const next = newEmail("pend-email-new");
    await page.goto("/settings");
    await page.getByRole("button", { name: "Change email" }).click();
    await page.getByLabel("New email").fill(next);
    await page.getByLabel("Current password").fill(PASSWORD);
    await page.getByRole("button", { name: "Send confirmation links" }).click();
    await expect(page.getByText(`We sent a link to ${email}`)).toBeVisible();
    const links = [await emailLink(next, "Confirm your email change"), await emailLink(email, "Confirm your email change")];

    await recordDirectly(id, { nextAttemptAt: ago(-60) });
    const other = await (await browser.newContext()).newPage();
    for (const link of links) {
      await other.goto(link);
      await other.getByRole("button", { name: /^(Confirm change|Continue)$/ }).click();
    }
    await expect(other).toHaveURL(/\/account-deleted\?id=/);
    expect((await admin.auth.admin.getUserById(id)).data.user?.email).toBe(next);
    expect(await db.user.findUnique({ where: { id }, select: { email: true, name: true } })).toEqual({ email: `${id}@deleted.invalid`, name: null });
  });

  test("a name saved while the request holds the user's lock isn't written back", async ({ browser }) => {
    const { page, id } = await account(browser, "pend-race");
    await db.user.update({ where: { id }, data: { name: "Before" } });
    await page.goto("/settings");
    await page.getByLabel("Display name").fill("Written during the request");

    let locked!: () => void;
    let commit!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const mayCommit = new Promise<void>((resolve) => (commit = resolve));
    // Stands in for the request: takes the user's lock, records, scrubs, commits
    const request = db.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
        locked();
        await mayCommit;
        await tx.accountDeletion.create({ data: { id: randomUUID(), userId: id, workspaceIds: [], nextAttemptAt: ago(-60) } });
        await tx.user.update({ where: { id }, data: { email: `${id}@deleted.invalid`, name: null } });
      },
      { timeout: 20_000 }
    );
    await isLocked;
    await page.getByRole("button", { name: "Save" }).first().click();
    await sleep(1_500);
    commit();
    await request;

    await expect(page).toHaveURL(/\/account-deleted\?id=/);
    expect(await db.user.findUnique({ where: { id }, select: { email: true, name: true } })).toEqual({ email: `${id}@deleted.invalid`, name: null });
  });
});

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

test.describe("reviews", () => {
  test("a queued review is never sent", async ({ browser }) => {
    const { page, id, email } = await account(browser, "rev-queued");
    const submissionId = await createSubmission(page, "Queued");
    await page.getByRole("button", { name: /request review/i }).click();
    await expect.poll(() => db.reviewJob.count({ where: { submissionId, status: "QUEUED" } })).toBe(1);

    await deleteThroughSettings(page, id, email);
    const anthropic = await fakeAnthropic([reviewMessage()]);
    const stop = await startWorker(anthropic.env);
    await sleep(3_000);
    await stop();
    await anthropic.close();
    expect(anthropic.requests()).toBe(0);
    expect(await db.reviewJob.count({ where: { submissionId } })).toBe(0);
  });

  test("a review queued after the request is refused before anything is sent", async ({ browser }) => {
    const { page, id } = await account(browser, "rev-late");
    const submissionId = await createSubmission(page, "Late");
    await recordDirectly(id, { nextAttemptAt: ago(-60) });
    const job = await db.reviewJob.create({ data: { submissionId, idempotencyKey: randomUUID() } });

    const anthropic = await fakeAnthropic([reviewMessage()]);
    const stop = await startWorker(anthropic.env);
    await expect.poll(async () => (await db.reviewJob.findUnique({ where: { id: job.id } }))?.status).toBe("FAILED");
    await stop();
    await anthropic.close();
    expect(anthropic.requests()).toBe(0);
    expect((await db.reviewJob.findUnique({ where: { id: job.id } }))?.lastError).toBe("Workspace is being deleted");
    expect(await db.review.count({ where: { submissionId } })).toBe(0);
  });

  test("a review already running finishes without leaving a result, and the worker carries on", async ({ browser }) => {
    const { page, id, email } = await account(browser, "rev-running");
    const submissionId = await createSubmission(page, "Running");
    let answer!: (value: { status: number; body?: unknown }) => void;
    const held = new Promise<{ status: number; body?: unknown }>((resolve) => (answer = resolve));
    const anthropic = await fakeAnthropic([{ hold: held }, reviewMessage()]);
    const stop = await startWorker(anthropic.env);

    await page.getByRole("button", { name: /request review/i }).click();
    await expect.poll(() => anthropic.requests(), { timeout: 30_000 }).toBe(1);
    await deleteThroughSettings(page, id, email);
    answer(reviewMessage());

    await sleep(3_000);
    expect(await db.review.count({ where: { submissionId } })).toBe(0);
    expect(await db.reviewJob.count({ where: { submissionId } })).toBe(0);

    // The worker still reviews other accounts
    const other = await account(browser, "rev-running-other");
    const otherSubmission = await createSubmission(other.page, "Still reviewed");
    await other.page.getByRole("button", { name: /request review/i }).click();
    await expect.poll(() => db.review.count({ where: { submissionId: otherSubmission } }), { timeout: 30_000 }).toBe(1);
    const { code } = await stop();
    await anthropic.close();
    expect(code).toBe(0);
  });

  test("a deletion while a finished review's save is being retried leaves nothing behind", async ({ browser }) => {
    const { page, id, email } = await account(browser, "rev-saving");
    const workspaceId = await workspaceOf(id);
    const submissionId = await createSubmission(page, "Saving");
    const anthropic = await fakeAnthropic([reviewMessage()]);
    const drop = async () => {
      await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS test_save_conflict ON public.reviews");
      await db.$executeRawUnsafe("DROP FUNCTION IF EXISTS public.test_save_conflict()");
    };
    let stop: Awaited<ReturnType<typeof startWorker>> | undefined;
    await drop();
    try {
      // Every save conflicts for as long as the submission exists
      await db.$executeRawUnsafe(`CREATE FUNCTION public.test_save_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF NEW."submissionId" = '${submissionId}' AND EXISTS (SELECT 1 FROM public.submissions WHERE id = '${submissionId}') THEN
            RAISE EXCEPTION 'test conflict' USING ERRCODE = 'serialization_failure';
          END IF;
          RETURN NEW;
        END $$`);
      await db.$executeRawUnsafe(`CREATE TRIGGER test_save_conflict BEFORE INSERT ON public.reviews
        FOR EACH ROW EXECUTE FUNCTION public.test_save_conflict()`);

      // Filled in first, so the deletion lands between two tries
      await openDangerZone(page);
      await page.getByLabel("Current password").fill(PASSWORD);
      await page.getByLabel("Type your email address to confirm").fill(email);
      stop = await startWorker(anthropic.env);
      await db.reviewJob.create({ data: { submissionId, idempotencyKey: randomUUID() } });
      await expect.poll(stop.output, { intervals: [50], timeout: 30_000 }).toContain("SERIALIZABLE conflict");
      await page.getByRole("button", { name: "Delete my account permanently" }).click();
      await expect(page).toHaveURL(/\/account-deleted\?id=/);

      await sleep(8_000); // longer than all the waits between tries
      const { code, output } = await stop();
      stop = undefined;
      expect(code).toBe(0);
      const tries = output.match(/starting transaction/g)!.length;
      expect(tries).toBeGreaterThan(1);
      expect(tries).toBeLessThan(10); // stopped by the deletion, not by running out
      expect(anthropic.requests()).toBe(1);
      expect(await snapshot(id, workspaceId)).toEqual(EMPTY);
    } finally {
      await stop?.();
      await drop();
      await anthropic.close();
    }
  });

  test("with the SDK's retries off, the job retries a transient Anthropic failure once per attempt", async ({ browser }) => {
    const { page } = await account(browser, "rev-retry");
    const submissionId = await createSubmission(page, "Retried");
    const anthropic = await fakeAnthropic([{ status: 529 }, reviewMessage()]);
    const stop = await startWorker(anthropic.env);
    await page.getByRole("button", { name: /request review/i }).click();

    await expect.poll(async () => (await db.reviewJob.findFirst({ where: { submissionId } }))?.lastError ?? null, { timeout: 30_000 }).not.toBeNull();
    const failed = await db.reviewJob.findFirstOrThrow({ where: { submissionId } });
    expect(failed).toMatchObject({ status: "QUEUED", attempts: 1 });
    expect(failed.availableAt.getTime()).toBeGreaterThan(Date.now() + 20_000);
    expect(anthropic.requests()).toBe(1);

    await db.reviewJob.update({ where: { id: failed.id }, data: { availableAt: new Date() } });
    await expect.poll(async () => (await db.reviewJob.findUnique({ where: { id: failed.id } }))?.status, { timeout: 30_000 }).toBe("SUCCEEDED");
    expect(anthropic.requests()).toBe(2);
    expect(await db.review.count({ where: { submissionId } })).toBe(1);
    await stop();
    await anthropic.close();
  });
});

// ---------------------------------------------------------------------------
// Races, failures, and retries
// ---------------------------------------------------------------------------

test("a file written after the database step is removed by the final sweep", async ({ browser }) => {
  const { page, id, email } = await account(browser, "race-file");
  const { workspaceId } = await seed(page, id);
  const deletionId = await deleteThroughSettings(page, id, email);
  // An upload that passed its checks before the request: its row was refused,
  // and removing its own file failed too
  await admin.storage.from("artifacts").upload(`${workspaceId}/s/orphan.pdf`, pdf().buffer, { contentType: "application/pdf" });
  expect(await filesIn(workspaceId)).toHaveLength(1);

  await finish(deletionId);
  expect(await filesIn(workspaceId)).toEqual([]);
});

test("a write racing the database step is deleted with it, and one after it fails", async ({ browser }) => {
  const { page, id } = await account(browser, "race-insert");
  const workspaceId = await workspaceOf(id);
  await seed(page, id);
  const deletionId = await recordDirectly(id);

  let release!: () => void;
  const mayCommit = new Promise<void>((resolve) => (release = resolve));
  const write = db.$transaction(
    async (tx) => {
      await tx.submission.create({
        data: { workspaceId, title: "In flight", address: "a", jurisdiction: "j", permitType: "BUILDING", projectType: "ADU", scopeOfWork: "s" },
      });
      await mayCommit;
    },
    { timeout: 30_000 }
  );
  const run = workerRun(deletionId);
  await sleep(4_000);
  // The worker's database step is waiting on this write's lock
  expect((await deletion(deletionId))?.dataDeletedAt).toBeNull();
  release();
  await write;
  await run;
  expect((await deletion(deletionId))?.dataDeletedAt).toBeInstanceOf(Date);
  expect(await db.submission.count({ where: { workspaceId } })).toBe(0);
  await expect(
    db.submission.create({
      data: { workspaceId, title: "After", address: "a", jurisdiction: "j", permitType: "BUILDING", projectType: "ADU", scopeOfWork: "s" },
    })
  ).rejects.toThrow();
});

test("resumes from every state a crash can leave, and a second run changes nothing", async ({ browser }) => {
  const bystander = await account(browser, "resume-bystander");
  const bystanderWorkspace = (await seed(bystander.page, bystander.id)).workspaceId;
  const bystanderBefore = await snapshot(bystander.id, bystanderWorkspace);

  const setups: [string, (a: Awaited<ReturnType<typeof account>>) => Promise<string>][] = [
    ["only recorded", (a) => recordDirectly(a.id)],
    [
      "Auth deleted",
      async (a) => {
        const deletionId = await recordDirectly(a.id);
        await admin.auth.admin.deleteUser(a.id);
        await db.accountDeletion.update({ where: { id: deletionId }, data: { authDeletedAt: new Date() } });
        return deletionId;
      },
    ],
    [
      "Auth and data deleted, files left",
      async (a) => {
        setFaults({ storage: "remove-unavailable" });
        const deletionId = await deleteThroughSettings(a.page, a.id, a.email);
        clearFaults();
        const d = await deletion(deletionId);
        expect(d).toMatchObject({ lastError: "STORAGE_UNAVAILABLE", filesClearedAt: null });
        expect(d?.dataDeletedAt).toBeInstanceOf(Date);
        return deletionId;
      },
    ],
    ["everything but the final sweep", (a) => deleteThroughSettings(a.page, a.id, a.email)],
  ];

  for (const [label, setup] of setups) {
    const a = await account(browser, `resume-${setups.findIndex(([l]) => l === label)}`);
    const { workspaceId } = await seed(a.page, a.id);
    const deletionId = await setup(a);
    await finish(deletionId);
    expect(await snapshot(a.id, workspaceId), label).toEqual(EMPTY);

    const done = await deletion(deletionId);
    const stop = await startWorker();
    await sleep(3_000);
    await stop();
    expect(await deletion(deletionId), label).toEqual(done);
    expect(await snapshot(bystander.id, bystanderWorkspace), label).toEqual(bystanderBefore);
  }
});

test("when Auth can't delete, the data and files still go, the account stays locked, and Auth follows later", async ({ browser }) => {
  const { page, id, email } = await account(browser, "auth-down");
  const { workspaceId } = await seed(page, id);
  const otherDevice = await freshSession(browser, email);

  setFaults({ auth: "delete-unavailable" });
  const deletionId = await deleteThroughSettings(page, id, email);
  clearFaults();
  await expect(page.getByRole("heading", { name: "Deletion in progress" })).toBeVisible();
  expect(await deletion(deletionId)).toMatchObject({ authDeletedAt: null, lastError: "AUTH_UNAVAILABLE" });
  expect(await snapshot(id, workspaceId)).toEqual({ ...EMPTY, auth: true });

  // The request signed out every session even though the Auth account remains
  await otherDevice.goto("/dashboard");
  await expect(otherDevice).toHaveURL("/login");
  // Its password still works with Supabase until Auth is deleted. The app
  // shows only the status page and recreates nothing.
  await signIn(otherDevice, email);
  await expect(otherDevice).toHaveURL(`/account-deleted?id=${deletionId}`);
  await otherDevice.goto("/settings");
  await expect(otherDevice).toHaveURL(`/account-deleted?id=${deletionId}`);
  expect(await db.user.count({ where: { id } })).toBe(0);
  expect(await db.workspaceMember.count({ where: { userId: id } })).toBe(0);

  await finish(deletionId);
  expect((await deletion(deletionId))?.authDeletedAt).toBeInstanceOf(Date);
  expect((await admin.auth.admin.getUserById(id)).data.user).toBeNull();
});

test("a configuration mismatch stops every step, and the worker keeps flagging it until fixed", async ({ browser }) => {
  const { page, id } = await account(browser, "mismatch");
  const { workspaceId } = await seed(page, id);
  const deletionId = await recordDirectly(id);
  const before = await snapshot(id, workspaceId);

  for (const faults of [{ auth: "other-project" }, { storage: "other-project" }]) {
    setFaults(faults);
    await due(deletionId);
    const output = await workerRun(deletionId);
    clearFaults();
    expect(output).toContain(`${deletionId} attempt`);
    expect(output).toContain("CONFIG_MISMATCH — NEEDS ATTENTION");
    const d = await deletion(deletionId);
    expect(d).toMatchObject({ lastError: "CONFIG_MISMATCH", authDeletedAt: null, dataDeletedAt: null });
    expect(d!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 55 * 60_000);
    expect(await snapshot(id, workspaceId)).toEqual(before);
  }

  // Listed again every time the worker starts
  const stop = await startWorker();
  await expect.poll(() => stop.output()).toContain("NEED ATTENTION");
  const { output } = await stop();
  expect(output).toContain(`${deletionId} (CONFIG_MISMATCH)`);

  await finish(deletionId);
  expect(await snapshot(id, workspaceId)).toEqual(EMPTY);
});

test("two workers never run one deletion at once", async ({ browser }) => {
  const { page, id } = await account(browser, "two-workers");
  await seed(page, id);
  const deletionId = await recordDirectly(id);
  const stops = await Promise.all([startWorker(), startWorker()]);
  await expect.poll(async () => (await deletion(deletionId))?.dataDeletedAt ?? null, { timeout: 45_000 }).not.toBeNull();
  await sleep(2_000);
  const outputs = await Promise.all(stops.map((stop) => stop()));
  const claims = outputs.map(({ output }) => output.split(`${deletionId} claimed`).length - 1);
  expect(claims.reduce((a, b) => a + b)).toBe(1);
  expect((await deletion(deletionId))?.attempts).toBe(1);
});

test("a live claim is left alone, and a run whose claim expired can't write", async ({ browser }) => {
  const { page, id } = await account(browser, "claims");
  const { workspaceId } = await seed(page, id);
  const deletionId = await recordDirectly(id);
  const before = await snapshot(id, workspaceId);

  await db.accountDeletion.update({ where: { id: deletionId }, data: { claimToken: "live-run", claimExpiresAt: ago(-5) } });
  const stop = await startWorker();
  await expect.poll(() => stop.output()).toContain("deletion(s) pending");
  await sleep(3_000);
  await stop();
  expect(await snapshot(id, workspaceId)).toEqual(before);
  expect((await deletion(deletionId))?.claimToken).toBe("live-run");

  // That run died without releasing. Its claim runs out and another run takes over.
  await db.accountDeletion.update({ where: { id: deletionId }, data: { claimExpiresAt: ago(1) } });
  await workerRun(deletionId);
  expect((await deletion(deletionId))?.dataDeletedAt).toBeInstanceOf(Date);

  // Whatever the old run tries next is fenced off
  const fenced = await db.$queryRaw<{ id: string }[]>`
    SELECT id FROM account_deletions WHERE id = ${deletionId} AND "claimToken" = 'live-run' FOR UPDATE`;
  expect(fenced).toEqual([]);
  const { count } = await db.accountDeletion.updateMany({ where: { id: deletionId, claimToken: "live-run" }, data: { completedAt: new Date() } });
  expect(count).toBe(0);
  expect((await deletion(deletionId))?.completedAt).toBeNull();
});

test("a worker restarted mid-deletion picks up where the last one stopped", async ({ browser }) => {
  const { page, id } = await account(browser, "restart");
  const { workspaceId } = await seed(page, id);
  const deletionId = await recordDirectly(id);

  setFaults({ storage: "remove-unavailable" });
  await workerRun(deletionId);
  clearFaults();
  const stopped = await deletion(deletionId);
  expect(stopped).toMatchObject({ lastError: "STORAGE_UNAVAILABLE", filesClearedAt: null });
  expect(stopped?.authDeletedAt && stopped.dataDeletedAt).toBeTruthy();
  expect(await filesIn(workspaceId)).toHaveLength(1);

  await due(deletionId);
  await workerRun(deletionId);
  expect(await filesIn(workspaceId)).toEqual([]);
  expect((await deletion(deletionId))?.lastError).toBeNull();
});

test("the same address can sign up again while the old deletion is pending, and after it completes", async ({ browser }) => {
  const old = await account(browser, "again");
  const { workspaceId } = await seed(old.page, old.id);
  const deletionId = await recordDirectly(old.id);
  await admin.auth.admin.deleteUser(old.id);
  await db.accountDeletion.update({ where: { id: deletionId }, data: { authDeletedAt: new Date(), nextAttemptAt: ago(-60) } });
  // The old row is still there, scrubbed, with its workspace and data
  expect((await snapshot(old.id, workspaceId)).submissions).toBe(1);

  const again = await account(browser, "again", old.email);
  expect(again.id).not.toBe(old.id);
  const fresh = await workspaceOf(again.id);
  expect(fresh).not.toBe(workspaceId);
  expect(await db.user.findUnique({ where: { id: again.id }, select: { email: true } })).toEqual({ email: old.email });
  await again.page.goto("/submissions");
  await expect(again.page.getByText("To be deleted")).toHaveCount(0);
  const before = await snapshot(again.id, fresh);

  await finish(deletionId);
  expect(await snapshot(old.id, workspaceId)).toEqual(EMPTY);
  expect(await snapshot(again.id, fresh)).toEqual(before);
  const page = await freshSession(browser, old.email);
  await expect(page.getByRole("heading", { name: "Dashboard" })).toBeVisible();
});

// The emergency stop in docs/SECURITY.md: it reaches every deployment at once,
// old ones included, because they all write to this one table.
test("pausing requests in the database refuses every new request and lets pending deletions finish", async ({ browser }) => {
  const pending = await account(browser, "pause-pending");
  const pendingWorkspace = (await seed(pending.page, pending.id)).workspaceId;
  const pendingId = await recordDirectly(pending.id);
  const { page, id, email } = await account(browser, "pause-request");
  const { workspaceId } = await seed(page, id);
  const before = await snapshot(id, workspaceId);

  await db.$executeRawUnsafe(`CREATE FUNCTION public.account_deletion_requests_paused() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'account deletion requests are paused'; END $$`);
  await db.$executeRawUnsafe(`CREATE TRIGGER account_deletion_requests_paused BEFORE INSERT ON public.account_deletions
    FOR EACH ROW EXECUTE FUNCTION public.account_deletion_requests_paused()`);
  try {
    await requestDeletion(page, email);
    await expect(page.getByText("Account deletion isn't available right now. Try again later.")).toBeVisible();
    expect(await db.accountDeletion.count({ where: { userId: id } })).toBe(0);
    expect(await snapshot(id, workspaceId)).toEqual(before);
    await page.goto("/submissions");
    await expect(page.getByText("To be deleted")).toBeVisible();

    await finish(pendingId);
    expect(await snapshot(pending.id, pendingWorkspace)).toEqual(EMPTY);
  } finally {
    await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS account_deletion_requests_paused ON public.account_deletions");
    await db.$executeRawUnsafe("DROP FUNCTION IF EXISTS public.account_deletion_requests_paused()");
  }

  await deleteThroughSettings(page, id, email);
});

// ---------------------------------------------------------------------------
// The status link
// ---------------------------------------------------------------------------

test.describe("the status link", () => {
  test("copies a link to this deletion that a signed-out browser can open, and that shows nothing about the account", async ({ browser }) => {
    const { page, id, email, context } = await account(browser, "link-copy");
    await db.user.update({ where: { id }, data: { name: "Private Name" } });
    const { workspaceId } = await seed(page, id);
    const workspace = await db.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const deletionId = await deleteThroughSettings(page, id, email);
    const status = `http://localhost:3000/account-deleted?id=${deletionId}`;

    // Below the status explanation, before the retention disclosure
    const card = page.locator("main");
    const text = await card.innerText();
    const order = ["Deletion in progress", "You don't need to do anything.", "Check your deletion status", "Copy status link", "Copies can remain"].map((t) =>
      text.indexOf(t)
    );
    expect(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), text).toBe(true);
    await expect(page.getByText("Keep this page's address")).toHaveCount(0);
    const section = page.getByRole("region", { name: "Check your deletion status" });
    await expect(section).toContainText("Save this link somewhere private so you can check your deletion progress later without signing in.");

    // Extra query parameters in the address bar are not copied
    await page.goto(`/account-deleted?id=${deletionId}&utm=mail`);
    await page.keyboard.press("Tab");
    const copy = page.getByRole("button", { name: "Copy status link" });
    await expect(copy).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Link copied!" })).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "Status link copied to the clipboard." })).toBeAttached();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(status);
    await expect(page.getByRole("button", { name: "Copy status link" })).toBeVisible({ timeout: 6_000 });

    const elsewhere = await (await browser.newContext()).newPage();
    const response = await elsewhere.goto(status);
    expect(response!.headers()["referrer-policy"] ?? (await elsewhere.locator('meta[name="referrer"]').getAttribute("content"))).toBe("no-referrer");
    await expect(elsewhere.getByRole("heading", { name: "Deletion in progress" })).toBeVisible();
    const html = await elsewhere.content();
    for (const secret of [email, email.split("@")[0], id, "Private Name", workspace.name, workspaceId]) expect(html, secret).not.toContain(secret);

    // The link opens this page and nothing else
    for (const path of ["/dashboard", "/settings", `/submissions?id=${deletionId}`]) {
      await elsewhere.goto(path);
      await expect(elsewhere, path).toHaveURL("/login");
    }
    expect((await elsewhere.context().cookies()).map((c) => c.value).join()).not.toContain(deletionId);
  });

  test("offers the link to copy by hand when the browser refuses the clipboard", async ({ browser }) => {
    const { id } = await account(browser, "link-manual");
    const deletionId = await recordDirectly(id, { nextAttemptAt: ago(-60) });
    const context = await browser.newContext();
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: () => Promise.reject(new DOMException("denied", "NotAllowedError")) } });
    });
    const page = await context.newPage();
    await page.goto(`/account-deleted?id=${deletionId}`);
    await expect(page.getByRole("heading", { name: "Deletion requested" })).toBeVisible();

    await page.getByRole("button", { name: "Copy status link" }).click();
    const field = page.getByRole("textbox", { name: "Status link" });
    await expect(field).toHaveValue(`http://localhost:3000/account-deleted?id=${deletionId}`);
    await expect(field).toBeFocused();
    await expect(field).toHaveAttribute("readonly", "");
    expect(await field.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart!, input.selectionEnd!))).toBe(
      `http://localhost:3000/account-deleted?id=${deletionId}`
    );
    await expect(page.getByRole("region", { name: "Check your deletion status" }).getByRole("alert")).toContainText("Select the link above and copy it yourself.");
    await expect(page.getByRole("button", { name: "Link copied!" })).toHaveCount(0);

    await page.setViewportSize({ width: 390, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  });

  test("is hidden once the deletion is complete, and an expired or made-up link says so", async ({ browser }) => {
    const { page, id } = await account(browser, "link-done");
    const deletionId = await recordDirectly(id);
    await finish(deletionId);
    const visitorPage = await (await browser.newContext()).newPage();
    await visitorPage.goto(`/account-deleted?id=${deletionId}`);
    await expect(visitorPage.getByRole("heading", { name: "Account deleted" })).toBeVisible();
    await expect(visitorPage.getByText("Check your deletion status")).toHaveCount(0);
    await expect(visitorPage.getByRole("button", { name: /status link/ })).toHaveCount(0);

    // Purged 30 days after completion
    await db.accountDeletion.update({ where: { id: deletionId }, data: { completedAt: ago(31 * 24 * 60) } });
    await workerRun(deletionId);
    for (const link of [`?id=${deletionId}`, `?id=${randomUUID()}`, "?id=not-a-uuid", "?id=", ""]) {
      const response = await page.goto(`/account-deleted${link}`);
      expect(response!.status(), link).toBe(200);
      await expect(page.getByRole("heading", { name: "No deletion found" }), link).toBeVisible();
      await expect(page.getByText("This status link has expired or isn't valid.")).toBeVisible();
      await expect(page.getByRole("button", { name: /status link/ })).toHaveCount(0);
    }
  });

  test("status links are random v4 UUIDs, different for every deletion", async ({ browser }) => {
    const ids = [];
    for (const name of ["link-id-1", "link-id-2", "link-id-3"]) {
      const { page, id, email } = await account(browser, name);
      ids.push(await deleteThroughSettings(page, id, email));
    }
    for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(new Set(ids).size).toBe(3);
  });
});
