import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, test } from "@playwright/test";
import { account, createSubmission, db, startWorker } from "./support";

// Saving a finished review when the database reports conflicts. Each model call
// costs money, so a conflict must repeat only the save. Workers here call a
// stand-in for the Anthropic API on this machine, which counts the calls.

const ANSWER = JSON.stringify({
  id: "msg_fake",
  type: "message",
  role: "assistant",
  model: "fake",
  content: [{ type: "text", text: JSON.stringify({ verdict: "LIKELY_APPROVE", summary: "Fine.", missingDocs: [], issues: [] }) }],
  stop_reason: "end_turn",
  stop_sequence: null,
  usage: { input_tokens: 1, output_tokens: 1 },
});

async function withModel(run: (calls: () => number) => Promise<void>) {
  let calls = 0;
  const server = createServer((request, response) => {
    request.resume();
    calls++;
    response.writeHead(200, { "content-type": "application/json" });
    response.end(ANSWER);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  // startWorker passes this process's environment on to the worker
  const env = {
    MOCK_REVIEWER: "false",
    ANTHROPIC_API_KEY: "local-fake-key",
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  };
  const before = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  try {
    await run(() => calls);
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    server.closeAllConnections();
    server.close();
  }
}

// Makes Postgres report a serialization failure when a review is saved for this
// submission, as long as `condition` holds. The sequence counts the tries,
// because it isn't rolled back with them.
async function withConflicts(submissionId: string, condition: string, run: (tries: () => Promise<number>) => Promise<void>) {
  const drop = async () => {
    await db.$executeRawUnsafe("DROP TRIGGER IF EXISTS test_save_conflict ON public.reviews");
    await db.$executeRawUnsafe("DROP FUNCTION IF EXISTS public.test_save_conflict()");
    await db.$executeRawUnsafe("DROP SEQUENCE IF EXISTS public.test_save_conflict_tries");
  };
  await drop();
  try {
    await db.$executeRawUnsafe("CREATE SEQUENCE public.test_save_conflict_tries MINVALUE 0 START 0");
    await db.$queryRaw`SELECT nextval('public.test_save_conflict_tries')`;
    await db.$executeRawUnsafe(`CREATE FUNCTION public.test_save_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE try bigint;
      BEGIN
        IF NEW."submissionId" = '${submissionId}' THEN
          try := nextval('public.test_save_conflict_tries');
          IF ${condition} THEN RAISE EXCEPTION 'test conflict' USING ERRCODE = 'serialization_failure'; END IF;
        END IF;
        RETURN NEW;
      END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER test_save_conflict BEFORE INSERT ON public.reviews
      FOR EACH ROW EXECUTE FUNCTION public.test_save_conflict()`);
    await run(async () => {
      const [{ n }] = await db.$queryRaw<{ n: number }[]>`SELECT last_value::int AS n FROM public.test_save_conflict_tries`;
      return n;
    });
  } finally {
    await drop();
  }
}

// Stopped even when a test fails, so they can't take the next test's jobs
const running = new Set<Awaited<ReturnType<typeof startWorker>>>();
async function worker() {
  const stop = await startWorker();
  running.add(stop);
  return () => {
    running.delete(stop);
    return stop();
  };
}
test.afterEach(async () => {
  await Promise.all([...running].map((stop) => stop()));
  running.clear();
});

const queue = (submissionId: string, count = 1) =>
  db.reviewJob.createMany({
    data: Array.from({ length: count }, (_, i) => ({ submissionId, idempotencyKey: `saves:${submissionId}:${i}` })),
  });

const done = (submissionIds: string[], count: number) =>
  expect
    .poll(() => db.reviewJob.count({ where: { submissionId: { in: submissionIds }, status: "SUCCEEDED" } }), { timeout: 60_000 })
    .toBe(count);

test("saves a review after repeated conflicts with one model call and one attempt", async ({ browser }) => {
  const { page } = await account(browser, "save-conflict");
  const submissionId = await createSubmission(page, "Conflicted save");
  await queue(submissionId);

  await withModel((calls) =>
    withConflicts(submissionId, "try <= 6", async (tries) => {
      const stop = await worker();
      await done([submissionId], 1);
      expect((await stop()).code).toBe(0);
      expect(await tries()).toBe(7);
      expect(calls()).toBe(1);
    })
  );

  expect(await db.reviewJob.findFirstOrThrow({ where: { submissionId } })).toMatchObject({ attempts: 1, lastError: null });
  expect((await db.review.findMany({ where: { submissionId } })).map((r) => r.revisionNumber)).toEqual([1]);
  expect((await db.submission.findUniqueOrThrow({ where: { id: submissionId } })).status).toBe("REVIEWED");
});

test("a submission deleted while its review is being saved stays deleted", async ({ browser }) => {
  const { page } = await account(browser, "save-deleted");
  const submissionId = await createSubmission(page, "Deleted during save");
  await page.goto("/submissions");
  await queue(submissionId);

  await withModel((calls) =>
    withConflicts(submissionId, `EXISTS (SELECT 1 FROM public.submissions WHERE id = '${submissionId}')`, async (tries) => {
      const stop = await worker();
      await expect.poll(tries, { intervals: [50] }).toBeGreaterThan(0);
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect.poll(() => db.submission.count({ where: { id: submissionId } })).toBe(0);

      // The worker moves on to other work
      const next = await createSubmission(page, "Reviewed afterwards");
      await queue(next);
      await done([next], 1);
      expect((await stop()).code).toBe(0);
      expect(calls()).toBe(2);
    })
  );

  expect(await db.submission.count({ where: { id: submissionId } })).toBe(0);
  expect(await db.review.count({ where: { submissionId } })).toBe(0);
  expect(await db.reviewJob.count({ where: { submissionId } })).toBe(0);
});

test("many workers saving at once make one model call per job, in every workspace", async ({ browser }) => {
  const { page, id: userId } = await account(browser, "save-stress");
  const first = await db.submission.findUniqueOrThrow({ where: { id: await createSubmission(page, "Stress") } });
  const submissions = [first];
  for (let i = 1; i < 4; i++) {
    const workspace = await db.workspace.create({ data: { name: `Stress ${i}`, members: { create: { userId, role: "OWNER" } } } });
    const { title, address, jurisdiction, permitType, projectType, scopeOfWork } = first;
    submissions.push(
      await db.submission.create({ data: { workspaceId: workspace.id, title, address, jurisdiction, permitType, projectType, scopeOfWork } })
    );
  }
  const perSubmission = 8;
  const ids = submissions.map((s) => s.id);
  for (const id of ids) await queue(id, perSubmission);

  await withModel(async (calls) => {
    const stops = await Promise.all(Array.from({ length: 6 }, worker));
    await done(ids, ids.length * perSubmission);
    const output = (await Promise.all(stops.map((stop) => stop()))).map((w) => w.output).join("\n");
    // Otherwise this run proved nothing
    expect(output).toContain("SERIALIZABLE conflict");
    expect(calls()).toBe(ids.length * perSubmission);
  });

  const jobs = await db.reviewJob.findMany({ where: { submissionId: { in: ids } } });
  expect(jobs.filter((job) => job.attempts !== 1)).toEqual([]);
  for (const { id, workspaceId } of submissions) {
    const reviews = await db.review.findMany({ where: { submissionId: id }, orderBy: { revisionNumber: "asc" } });
    expect(reviews.map((r) => r.revisionNumber)).toEqual(Array.from({ length: perSubmission }, (_, i) => i + 1));
    expect(reviews.every((r) => r.workspaceId === workspaceId)).toBe(true);
  }
});
