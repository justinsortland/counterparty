import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// enqueueReviewJob() calls db.reviewJob.upsert() directly. We mock the "@/lib/db"
// module's `db` export so no real Prisma client / database is touched, and so
// we can assert on the exact upsert() call shape and control what it resolves to.
// ---------------------------------------------------------------------------

const { mockUpsert, mockQueryRaw, mockUpdateMany } = vi.hoisted(() => ({
  mockUpsert: vi.fn(),
  mockQueryRaw: vi.fn(),
  mockUpdateMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    reviewJob: { upsert: mockUpsert, updateMany: mockUpdateMany },
    $queryRaw: mockQueryRaw,
  },
}));

const { enqueueReviewJob, claimNextReviewJob, failReviewJob, recoverStaleReviewJobs } =
  await import("../review-jobs");

beforeEach(() => {
  mockUpsert.mockReset();
  mockQueryRaw.mockReset();
  mockUpdateMany.mockReset();
  // Default: ownership guard always matches one row unless a test overrides
  // this to simulate a lost race (count: 0).
  mockUpdateMany.mockResolvedValue({ count: 1 });
});

describe("enqueueReviewJob — creating a new queued job", () => {
  it("calls db.reviewJob.upsert with the correct where/create shape and returns the created job", async () => {
    const createdJob = {
      id: "job-1",
      submissionId: "sub-1",
      status: "QUEUED",
      attempts: 0,
      maxAttempts: 3,
      idempotencyKey: "key-1",
    };
    mockUpsert.mockResolvedValue(createdJob);

    const result = await enqueueReviewJob("sub-1", "key-1");

    expect(mockUpsert).toHaveBeenCalledWith({
      where: { idempotencyKey: "key-1" },
      update: {},
      create: {
        submissionId: "sub-1",
        idempotencyKey: "key-1",
        maxAttempts: 3,
      },
    });
    expect(result).toBe(createdJob);
  });
});

describe("enqueueReviewJob — maxAttempts defaulting", () => {
  it("defaults maxAttempts to 3 when not provided", async () => {
    mockUpsert.mockResolvedValue({});

    await enqueueReviewJob("sub-1", "key-1");

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ maxAttempts: 3 }),
      })
    );
  });

  it("passes through a custom maxAttempts value", async () => {
    mockUpsert.mockResolvedValue({});

    await enqueueReviewJob("sub-1", "key-1", 5);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ maxAttempts: 5 }),
      })
    );
  });
});

describe("enqueueReviewJob — duplicate idempotency key", () => {
  it("returns the existing job unchanged and does not overwrite fields via the update clause", async () => {
    const existingJob = {
      id: "job-existing",
      submissionId: "sub-original",
      status: "RUNNING",
      attempts: 1,
      maxAttempts: 3,
      idempotencyKey: "key-dup",
    };
    mockUpsert.mockResolvedValue(existingJob);

    const result = await enqueueReviewJob("sub-different", "key-dup", 5);

    expect(mockUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { idempotencyKey: "key-dup" },
        update: {},
      })
    );
    expect(result).toBe(existingJob);
    expect(result.submissionId).toBe("sub-original");
  });
});

// ---------------------------------------------------------------------------
// claimNextReviewJob() executes a raw CTE + UPDATE ... RETURNING statement via
// db.$queryRaw. These unit tests only verify the function's call shape and
// return-value mapping against a mocked $queryRaw — they cannot and do not
// prove the real `FOR UPDATE SKIP LOCKED` concurrency guarantee. That must be
// verified manually against the live dev database as a separate step.
// ---------------------------------------------------------------------------

describe("claimNextReviewJob — a row is available to claim", () => {
  it("returns the claimed job when $queryRaw resolves with a row", async () => {
    const claimedJob = {
      id: "job-1",
      submissionId: "sub-1",
      status: "RUNNING",
      attempts: 1,
      maxAttempts: 3,
      availableAt: new Date(),
      lockedAt: new Date(),
      lockedBy: "worker-1",
      startedAt: new Date(),
      completedAt: null,
      lastError: null,
      idempotencyKey: "key-1",
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    mockQueryRaw.mockResolvedValue([claimedJob]);

    const result = await claimNextReviewJob("worker-1");

    expect(result).toEqual(claimedJob);
  });

  it("passes the workerId through to the parameterized raw query", async () => {
    mockQueryRaw.mockResolvedValue([]);

    await claimNextReviewJob("worker-42");

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const sqlArg = mockQueryRaw.mock.calls[0][0];
    expect(sqlArg.values).toContain("worker-42");
  });
});

describe("claimNextReviewJob — no eligible rows", () => {
  it("returns null when $queryRaw resolves with an empty array", async () => {
    mockQueryRaw.mockResolvedValue([]);

    const result = await claimNextReviewJob("worker-1");

    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// failReviewJob() transitions an already-claimed job (attempts already
// incremented by claimNextReviewJob()) out of RUNNING based on `retryable`
// and whether attempts remain. As of Task 1 (ownership fencing), the update
// is ownership-guarded via db.reviewJob.updateMany() — WHERE id + status =
// RUNNING + lockedBy + attempts all match the values captured at claim time
// — and the zero-rows-matched case is a benign no-op (`applied: false`),
// not an error.
// ---------------------------------------------------------------------------

describe("failReviewJob — retryable, attempts remaining → QUEUED", () => {
  it("requeues the job with backoff, clears lock/startedAt, and does not set completedAt", async () => {
    const job = { id: "job-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    const result = await failReviewJob(job, "temporary Anthropic 429", true);

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "RUNNING", lockedBy: "worker-1", attempts: 1 },
      data: {
        status: "QUEUED",
        lastError: "temporary Anthropic 429",
        lockedAt: null,
        lockedBy: null,
        startedAt: null,
        availableAt: expect.any(Date),
      },
    });
    expect(result).toEqual({ applied: true });
  });

  it("does not increment attempts itself", async () => {
    const job = { id: "job-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await failReviewJob(job, "err", true);

    const call = mockUpdateMany.mock.calls[0][0];
    expect(call.data).not.toHaveProperty("attempts");
  });
});

describe("failReviewJob — retryable, attempts exhausted → DEAD_LETTER", () => {
  it("transitions to DEAD_LETTER, sets completedAt, clears lock", async () => {
    const job = { id: "job-2", attempts: 3, maxAttempts: 3, lockedBy: "worker-1" };

    await failReviewJob(job, "persistent failure", true);

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-2", status: "RUNNING", lockedBy: "worker-1", attempts: 3 },
      data: {
        status: "DEAD_LETTER",
        lastError: "persistent failure",
        completedAt: expect.any(Date),
        lockedAt: null,
        lockedBy: null,
      },
    });
  });
});

describe("failReviewJob — non-retryable → FAILED", () => {
  it("transitions to FAILED regardless of attempts remaining", async () => {
    const job = { id: "job-3", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await failReviewJob(job, "missing submission", false);

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-3", status: "RUNNING", lockedBy: "worker-1", attempts: 1 },
      data: {
        status: "FAILED",
        lastError: "missing submission",
        completedAt: expect.any(Date),
        lockedAt: null,
        lockedBy: null,
      },
    });
  });
});

describe("failReviewJob — backoff calculation", () => {
  it("computes ~30s backoff after attempt 1 (30 * 2^0)", async () => {
    const before = Date.now();
    await failReviewJob({ id: "job-1", attempts: 1, maxAttempts: 5, lockedBy: "worker-1" }, "err", true);

    const availableAt: Date = mockUpdateMany.mock.calls[0][0].data.availableAt;
    const deltaSeconds = (availableAt.getTime() - before) / 1000;
    expect(deltaSeconds).toBeGreaterThan(28);
    expect(deltaSeconds).toBeLessThan(32);
  });

  it("computes ~60s backoff after attempt 2 (30 * 2^1)", async () => {
    const before = Date.now();
    await failReviewJob({ id: "job-1", attempts: 2, maxAttempts: 5, lockedBy: "worker-1" }, "err", true);

    const availableAt: Date = mockUpdateMany.mock.calls[0][0].data.availableAt;
    const deltaSeconds = (availableAt.getTime() - before) / 1000;
    expect(deltaSeconds).toBeGreaterThan(58);
    expect(deltaSeconds).toBeLessThan(62);
  });

  it("caps backoff at 15 minutes for a high attempts value", async () => {
    const before = Date.now();
    await failReviewJob({ id: "job-1", attempts: 20, maxAttempts: 25, lockedBy: "worker-1" }, "err", true);

    const availableAt: Date = mockUpdateMany.mock.calls[0][0].data.availableAt;
    const deltaSeconds = (availableAt.getTime() - before) / 1000;
    expect(deltaSeconds).toBeGreaterThan(898);
    expect(deltaSeconds).toBeLessThan(902);
  });
});

// ---------------------------------------------------------------------------
// failReviewJob() — ownership guard (Task 1)
//
// These are mocked unit tests: they prove the ownership-guarded WHERE clause
// is constructed correctly and that a zero-row match is treated as a benign
// no-op with a visible `applied: false` signal, not real Postgres row-lock
// concurrency semantics (see claimNextReviewJob()'s tests above for the same
// caveat already established in this file).
// ---------------------------------------------------------------------------

describe("failReviewJob — ownership guard", () => {
  it("returns applied: false, does not throw, when the guarded update matches zero rows (ownership already lost)", async () => {
    mockUpdateMany.mockResolvedValue({ count: 0 });
    const job = { id: "job-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    const result = await failReviewJob(job, "err", true);

    expect(result).toEqual({ applied: false });
  });

  it("a matching workerId with a DIFFERENT attempts value still sends attempts in the WHERE clause — lockedBy alone is not sufficient identity", async () => {
    // This asserts the call SHAPE includes attempts in the ownership WHERE,
    // which is what actually causes Postgres to reject a mismatched-attempts
    // update in the real DB; the mock always resolves per its configured
    // return value regardless of the WHERE clause contents, so it cannot
    // itself simulate the row-match failing — only real Postgres can.
    const job = { id: "job-1", attempts: 2, maxAttempts: 3, lockedBy: "worker-1" };

    await failReviewJob(job, "err", true);

    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ lockedBy: "worker-1", attempts: 2 }),
      })
    );
  });
});

// ---------------------------------------------------------------------------
// recoverStaleReviewJobs() — stale RUNNING job recovery (Task 2)
//
// Detection (the WHERE lockedAt < cutoff filtering) happens inside a raw SQL
// statement executed against a mocked db.$queryRaw — these tests control
// what that mock resolves to directly, they do not exercise the real SQL
// predicate against Postgres. What they prove: given a set of candidate
// stale rows, recoverStaleReviewJobs() reuses failReviewJob()'s existing
// transition logic correctly, and does nothing beyond whatever the (mocked)
// detection query returned.
// ---------------------------------------------------------------------------

describe("recoverStaleReviewJobs — stale RUNNING job, attempts remaining", () => {
  it("requeues it via failReviewJob() with a synthetic abandonment message and retryable: true", async () => {
    mockQueryRaw.mockResolvedValue([
      { id: "job-stale-1", attempts: 1, maxAttempts: 3, lockedBy: "dead-worker" },
    ]);

    const outcomes = await recoverStaleReviewJobs();

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-stale-1", status: "RUNNING", lockedBy: "dead-worker", attempts: 1 },
      data: expect.objectContaining({
        status: "QUEUED",
        lastError: expect.stringContaining("abandoned"),
      }),
    });
    expect(outcomes).toEqual([{ jobId: "job-stale-1", applied: true }]);
  });
});

describe("recoverStaleReviewJobs — stale RUNNING job, attempts exhausted", () => {
  it("dead-letters it via failReviewJob()", async () => {
    mockQueryRaw.mockResolvedValue([
      { id: "job-stale-2", attempts: 3, maxAttempts: 3, lockedBy: "dead-worker" },
    ]);

    const outcomes = await recoverStaleReviewJobs();

    expect(mockUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-stale-2", status: "RUNNING", lockedBy: "dead-worker", attempts: 3 },
      data: expect.objectContaining({
        status: "DEAD_LETTER",
        lastError: expect.stringContaining("abandoned"),
      }),
    });
    expect(outcomes).toEqual([{ jobId: "job-stale-2", applied: true }]);
  });
});

describe("recoverStaleReviewJobs — no stale candidates returned by detection", () => {
  it("performs no transition when the (mocked) detection query returns no rows — e.g. a recently-locked active job", async () => {
    mockQueryRaw.mockResolvedValue([]);

    const outcomes = await recoverStaleReviewJobs();

    expect(mockUpdateMany).not.toHaveBeenCalled();
    expect(outcomes).toEqual([]);
  });

  it("passes a cutoff Date derived from the given threshold into the raw query", async () => {
    mockQueryRaw.mockResolvedValue([]);
    const before = Date.now();

    await recoverStaleReviewJobs(15 * 60 * 1000);

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    const sqlArg = mockQueryRaw.mock.calls[0][0];
    const cutoff: Date = sqlArg.values[0];
    const deltaMs = before - cutoff.getTime();
    expect(deltaMs).toBeGreaterThan(15 * 60 * 1000 - 1000);
    expect(deltaMs).toBeLessThan(15 * 60 * 1000 + 1000);
  });
});

describe("recoverStaleReviewJobs — concurrency safety at the application level", () => {
  // This does NOT prove real Postgres FOR UPDATE SKIP LOCKED concurrency —
  // only a live-DB test could. What it proves: given the ownership-guard
  // design from Task 1, if a second "sweep" (or a race with the original
  // worker finishing) targets the same job after the first sweep already
  // transitioned it, the second attempt's guarded update naturally resolves
  // to a no-op (applied: false) rather than double-transitioning the job.
  it("a second recovery pass over the same stale job (simulated via a zero-count updateMany) is a safe no-op, not a duplicate transition", async () => {
    const staleJob = { id: "job-stale-3", attempts: 1, maxAttempts: 3, lockedBy: "dead-worker" };

    mockQueryRaw.mockResolvedValue([staleJob]);
    mockUpdateMany.mockResolvedValueOnce({ count: 1 }); // first sweep wins
    const firstOutcomes = await recoverStaleReviewJobs();

    mockQueryRaw.mockResolvedValue([staleJob]); // second sweep still "sees" the row
    mockUpdateMany.mockResolvedValueOnce({ count: 0 }); // but loses the ownership race
    const secondOutcomes = await recoverStaleReviewJobs();

    expect(firstOutcomes).toEqual([{ jobId: "job-stale-3", applied: true }]);
    expect(secondOutcomes).toEqual([{ jobId: "job-stale-3", applied: false }]);
    expect(mockUpdateMany).toHaveBeenCalledTimes(2);
  });
});
