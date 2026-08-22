import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// enqueueReviewJob() calls db.reviewJob.upsert() directly. We mock the "@/lib/db"
// module's `db` export so no real Prisma client / database is touched, and so
// we can assert on the exact upsert() call shape and control what it resolves to.
// ---------------------------------------------------------------------------

const { mockUpsert, mockQueryRaw, mockUpdate } = vi.hoisted(() => ({
  mockUpsert: vi.fn(),
  mockQueryRaw: vi.fn(),
  mockUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    reviewJob: { upsert: mockUpsert, update: mockUpdate },
    $queryRaw: mockQueryRaw,
  },
}));

const { enqueueReviewJob, claimNextReviewJob, failReviewJob } = await import(
  "../review-jobs"
);

beforeEach(() => {
  mockUpsert.mockReset();
  mockQueryRaw.mockReset();
  mockUpdate.mockReset();
  mockUpdate.mockResolvedValue({});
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
// and whether attempts remain.
// ---------------------------------------------------------------------------

describe("failReviewJob — retryable, attempts remaining → QUEUED", () => {
  it("requeues the job with backoff, clears lock/startedAt, and does not set completedAt", async () => {
    const job = { id: "job-1", attempts: 1, maxAttempts: 3 };

    await failReviewJob(job, "temporary Anthropic 429", true);

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "job-1" },
      data: {
        status: "QUEUED",
        lastError: "temporary Anthropic 429",
        lockedAt: null,
        lockedBy: null,
        startedAt: null,
        availableAt: expect.any(Date),
      },
    });
  });

  it("does not increment attempts itself", async () => {
    const job = { id: "job-1", attempts: 1, maxAttempts: 3 };

    await failReviewJob(job, "err", true);

    const call = mockUpdate.mock.calls[0][0];
    expect(call.data).not.toHaveProperty("attempts");
  });
});

describe("failReviewJob — retryable, attempts exhausted → DEAD_LETTER", () => {
  it("transitions to DEAD_LETTER, sets completedAt, clears lock", async () => {
    const job = { id: "job-2", attempts: 3, maxAttempts: 3 };

    await failReviewJob(job, "persistent failure", true);

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "job-2" },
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
    const job = { id: "job-3", attempts: 1, maxAttempts: 3 };

    await failReviewJob(job, "missing submission", false);

    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "job-3" },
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
    await failReviewJob({ id: "job-1", attempts: 1, maxAttempts: 5 }, "err", true);

    const availableAt: Date = mockUpdate.mock.calls[0][0].data.availableAt;
    const deltaSeconds = (availableAt.getTime() - before) / 1000;
    expect(deltaSeconds).toBeGreaterThan(28);
    expect(deltaSeconds).toBeLessThan(32);
  });

  it("computes ~60s backoff after attempt 2 (30 * 2^1)", async () => {
    const before = Date.now();
    await failReviewJob({ id: "job-1", attempts: 2, maxAttempts: 5 }, "err", true);

    const availableAt: Date = mockUpdate.mock.calls[0][0].data.availableAt;
    const deltaSeconds = (availableAt.getTime() - before) / 1000;
    expect(deltaSeconds).toBeGreaterThan(58);
    expect(deltaSeconds).toBeLessThan(62);
  });

  it("caps backoff at 15 minutes for a high attempts value", async () => {
    const before = Date.now();
    await failReviewJob({ id: "job-1", attempts: 20, maxAttempts: 25 }, "err", true);

    const availableAt: Date = mockUpdate.mock.calls[0][0].data.availableAt;
    const deltaSeconds = (availableAt.getTime() - before) / 1000;
    expect(deltaSeconds).toBeGreaterThan(898);
    expect(deltaSeconds).toBeLessThan(902);
  });
});
