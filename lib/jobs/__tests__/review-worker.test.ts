import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// runReviewWorker() imports claimNextReviewJob/recoverStaleReviewJobs from
// "@/lib/jobs/review-jobs" and processReviewJob from
// "@/lib/jobs/process-review-job". This codebase's Vitest setup has no
// path-alias resolution configured (see process-review-job.test.ts), so both
// modules are fully mocked here, following the established
// vi.hoisted()/vi.mock() convention used throughout lib/jobs/__tests__.
//
// Timing (idle/error backoff sleeps and the 5-minute stale-recovery
// interval) is injected via runReviewWorker's `sleep` and `now` options —
// no test waits on a real 5-second/5-minute wall-clock delay. `sleep` is a
// controllable mock that resolves immediately unless a test needs to hold
// it open (deferred) to assert something about the state *during* a wait;
// `now` is a manually-advanced counter standing in for a real clock.
// ---------------------------------------------------------------------------

const { mockClaimNextReviewJob, mockRecoverStaleReviewJobs, mockProcessReviewJob, mockSweep, mockReport } = vi.hoisted(() => ({
  mockClaimNextReviewJob: vi.fn(),
  mockRecoverStaleReviewJobs: vi.fn(),
  mockProcessReviewJob: vi.fn(),
  mockSweep: vi.fn(),
  mockReport: vi.fn(),
}));

vi.mock("@/lib/account-deletion/run", () => ({
  sweepAccountDeletions: mockSweep,
  reportDeletions: mockReport,
}));

vi.mock("@/lib/jobs/review-jobs", () => ({
  claimNextReviewJob: mockClaimNextReviewJob,
  recoverStaleReviewJobs: mockRecoverStaleReviewJobs,
}));

vi.mock("@/lib/jobs/process-review-job", () => ({
  processReviewJob: mockProcessReviewJob,
}));

const { runReviewWorker } = await import("../review-worker");

const WORKER_ID = "review-worker-test";

// A never-settles-on-its-own controllable delay, standing in for the real
// idle/error backoff sleep. Resolves as soon as either the caller settles it
// via `resolve()` or the given AbortSignal fires — mirroring the production
// abortableSleep()'s "interruptible by shutdown" contract closely enough for
// these tests, without any real setTimeout.
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function makeAbortableMockSleep() {
  const calls: number[] = [];
  const sleep = vi.fn((ms: number, signal: AbortSignal) => {
    calls.push(ms);
    return new Promise<void>((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      signal.addEventListener("abort", () => resolve(), { once: true });
      // Resolve on the next microtask tick by default so the loop keeps
      // advancing between assertions without a real timer; tests that need
      // to inspect in-between state just await a couple of microtask ticks.
      queueMicrotask(resolve);
    });
  });
  return { sleep, calls };
}

async function flush(times = 10) {
  for (let i = 0; i < times; i++) {
    await Promise.resolve();
  }
}

beforeEach(() => {
  mockClaimNextReviewJob.mockReset();
  mockRecoverStaleReviewJobs.mockReset();
  mockProcessReviewJob.mockReset();
  mockRecoverStaleReviewJobs.mockResolvedValue([]);
  mockProcessReviewJob.mockResolvedValue(undefined);
  mockSweep.mockReset();
  mockReport.mockReset();
  mockSweep.mockResolvedValue(undefined);
  mockReport.mockResolvedValue(undefined);
});

describe("runReviewWorker — account deletions", () => {
  it("reports and sweeps deletions at startup, then again once the interval has elapsed", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();
    let clock = 0;
    let claims = 0;
    mockClaimNextReviewJob.mockImplementation(() => {
      claims++;
      clock += 30_000;
      if (claims >= 3) controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep, now: () => clock });

    expect(mockReport).toHaveBeenCalledTimes(1);
    // At start, then at 60 seconds
    expect(mockSweep).toHaveBeenCalledTimes(2);
  });

  it("keeps processing reviews when the deletion sweep fails", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    mockSweep.mockRejectedValue(new Error("database down"));
    const job = { id: "job-1", submissionId: "sub-1" };
    mockClaimNextReviewJob.mockImplementationOnce(() => Promise.resolve(job)).mockImplementation(() => {
      controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep });

    expect(mockProcessReviewJob).toHaveBeenCalledWith(job);
    expect(errors.mock.calls.some(([line]) => String(line).includes("deletion sweep failed"))).toBe(true);
    errors.mockRestore();
  });
});

describe("runReviewWorker — startup stale recovery", () => {
  it("runs recoverStaleReviewJobs() once before the first claim attempt", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();
    mockClaimNextReviewJob.mockImplementation(() => {
      controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep });

    expect(mockRecoverStaleReviewJobs).toHaveBeenCalledTimes(1);
    const recoveryOrder = mockRecoverStaleReviewJobs.mock.invocationCallOrder[0];
    const claimOrder = mockClaimNextReviewJob.mock.invocationCallOrder[0];
    expect(recoveryOrder).toBeLessThan(claimOrder);
  });
});

describe("runReviewWorker — job available", () => {
  it("claims the job and calls processReviewJob() with it", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();
    const job = { id: "job-1", submissionId: "sub-1" };

    mockClaimNextReviewJob.mockImplementationOnce(() => Promise.resolve(job)).mockImplementation(() => {
      controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep });

    expect(mockProcessReviewJob).toHaveBeenCalledWith(job);
  });
});

describe("runReviewWorker — no job available", () => {
  it("sleeps before polling again", async () => {
    const controller = new AbortController();
    const { sleep, calls } = makeAbortableMockSleep();

    let claimCount = 0;
    mockClaimNextReviewJob.mockImplementation(() => {
      claimCount++;
      if (claimCount >= 2) controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep, idleSleepMs: 5_000 });

    expect(calls).toContain(5_000);
    expect(mockProcessReviewJob).not.toHaveBeenCalled();
  });
});

describe("runReviewWorker — concurrency stays at 1", () => {
  it("does not claim a second job while the first processReviewJob() call is still in flight", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();
    const job1 = { id: "job-1", submissionId: "sub-1" };
    const job2 = { id: "job-2", submissionId: "sub-2" };
    const inFlight = deferred<void>();

    let claimCount = 0;
    mockClaimNextReviewJob.mockImplementation(() => {
      claimCount++;
      if (claimCount === 1) return Promise.resolve(job1);
      if (claimCount === 2) return Promise.resolve(job2);
      controller.abort();
      return Promise.resolve(null);
    });
    mockProcessReviewJob.mockImplementation((j: { id: string }) => {
      if (j.id === "job-1") return inFlight.promise;
      return Promise.resolve();
    });

    const workerPromise = runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep });

    await flush();
    expect(mockClaimNextReviewJob).toHaveBeenCalledTimes(1);
    expect(mockProcessReviewJob).toHaveBeenCalledTimes(1);

    inFlight.resolve();
    await flush();

    await workerPromise;

    expect(mockClaimNextReviewJob).toHaveBeenCalledTimes(3);
    expect(mockProcessReviewJob).toHaveBeenCalledWith(job1);
    expect(mockProcessReviewJob).toHaveBeenCalledWith(job2);
  });
});

describe("runReviewWorker — periodic stale recovery", () => {
  it("runs recoverStaleReviewJobs() again once the 5-minute interval has elapsed", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();

    let currentTime = 0;
    const now = () => currentTime;
    const staleRecoveryIntervalMs = 5 * 60 * 1000;

    let claimCount = 0;
    mockClaimNextReviewJob.mockImplementation(() => {
      claimCount++;
      // Simulate time passing across loop iterations. By the 3rd claim
      // attempt the interval has elapsed, so the *next* iteration's
      // interval check (before the 4th claim) should trigger a 2nd sweep.
      currentTime += staleRecoveryIntervalMs / 2;
      if (claimCount >= 4) controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({
      workerId: WORKER_ID,
      signal: controller.signal,
      sleep,
      now,
      staleRecoveryIntervalMs,
    });

    expect(mockRecoverStaleReviewJobs).toHaveBeenCalledTimes(2);
  });
});

describe("runReviewWorker — abort stops future claims", () => {
  it("stops claiming once the abort signal fires", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();

    let claimCount = 0;
    mockClaimNextReviewJob.mockImplementation(() => {
      claimCount++;
      if (claimCount === 2) controller.abort();
      return Promise.resolve(null);
    });

    await runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep });

    expect(mockClaimNextReviewJob).toHaveBeenCalledTimes(2);
  });
});

describe("runReviewWorker — abort while a job is in flight", () => {
  it("lets the in-flight processReviewJob() call finish, then does not claim again", async () => {
    const controller = new AbortController();
    const { sleep } = makeAbortableMockSleep();
    const job = { id: "job-1", submissionId: "sub-1" };
    const inFlight = deferred<void>();

    mockClaimNextReviewJob.mockImplementationOnce(() => Promise.resolve(job)).mockImplementation(() => {
      throw new Error("should not claim again after abort");
    });
    mockProcessReviewJob.mockImplementation(() => inFlight.promise);

    const workerPromise = runReviewWorker({ workerId: WORKER_ID, signal: controller.signal, sleep });

    await flush();
    expect(mockProcessReviewJob).toHaveBeenCalledTimes(1);

    controller.abort();
    await flush();
    // Still waiting on the in-flight job — the loop must not have claimed
    // (and thus not thrown from the "should not claim again" guard) yet.
    inFlight.resolve();

    await expect(workerPromise).resolves.toBeUndefined();
    expect(mockClaimNextReviewJob).toHaveBeenCalledTimes(1);
  });
});

describe("runReviewWorker — unexpected loop error", () => {
  it("does not crash the loop and waits before retrying, instead of a tight retry", async () => {
    const controller = new AbortController();
    const { sleep, calls } = makeAbortableMockSleep();

    let claimCount = 0;
    mockClaimNextReviewJob.mockImplementation(() => {
      claimCount++;
      if (claimCount === 1) {
        return Promise.reject(new Error("connection reset"));
      }
      controller.abort();
      return Promise.resolve(null);
    });

    await expect(
      runReviewWorker({
        workerId: WORKER_ID,
        signal: controller.signal,
        sleep,
        errorBackoffMs: 5_678,
        idleSleepMs: 1_234,
      })
    ).resolves.toBeUndefined();

    expect(mockClaimNextReviewJob).toHaveBeenCalledTimes(2);
    // The FIRST sleep call is the one triggered by the unexpected claim
    // error — confirming a genuine backoff wait occurred before retrying,
    // using the distinct errorBackoffMs value rather than a tight loop.
    expect(calls[0]).toBe(5_678);
    expect(mockProcessReviewJob).not.toHaveBeenCalled();
  });
});
