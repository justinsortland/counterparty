import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { ReviewJob } from "@prisma/client";

export async function enqueueReviewJob(
  submissionId: string,
  idempotencyKey: string,
  maxAttempts: number = 3
): Promise<ReviewJob> {
  return db.reviewJob.upsert({
    where: { idempotencyKey },
    update: {},
    create: {
      submissionId,
      idempotencyKey,
      maxAttempts,
    },
  });
}

// Atomically claims the oldest eligible queued job for the given worker.
//
// The whole "find eligible row + lock it + update it" operation happens as a
// single Postgres statement (CTE + UPDATE ... RETURNING) using
// `FOR UPDATE SKIP LOCKED` so concurrent workers never contend on or
// double-claim the same row. This is safer than a multi-statement
// interactive transaction under pgbouncer transaction-pooling mode, since
// it's inherently one round-trip.
//
// NOTE: this only proves correct query shape/mapping via mocked unit tests.
// The actual `FOR UPDATE SKIP LOCKED` concurrency guarantee must be verified
// manually against the live dev database — that is a separate, later step.
export async function claimNextReviewJob(
  workerId: string
): Promise<ReviewJob | null> {
  const rows = await db.$queryRaw<ReviewJob[]>(Prisma.sql`
    WITH next_job AS (
      SELECT "id"
      FROM "review_jobs"
      WHERE "status" = 'QUEUED'
        AND "availableAt" <= NOW()
        AND "attempts" < "maxAttempts"
      ORDER BY "availableAt" ASC, "createdAt" ASC, "id" ASC
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    UPDATE "review_jobs"
    SET
      "status" = 'RUNNING',
      "attempts" = "review_jobs"."attempts" + 1,
      "lockedAt" = NOW(),
      "lockedBy" = ${workerId},
      "startedAt" = NOW(),
      "updatedAt" = NOW()
    FROM next_job
    WHERE "review_jobs"."id" = next_job."id"
    RETURNING "review_jobs".*
  `);

  return rows[0] ?? null;
}

const BASE_BACKOFF_SECONDS = 30;
const MAX_BACKOFF_SECONDS = 15 * 60;

// Deterministic exponential backoff for the Nth retry (N = job.attempts,
// already incremented by claimNextReviewJob() at claim time): 30s * 2^(N-1),
// capped at 15 minutes.
function computeBackoffAvailableAt(attempts: number): Date {
  const backoffSeconds = Math.min(
    BASE_BACKOFF_SECONDS * 2 ** (attempts - 1),
    MAX_BACKOFF_SECONDS
  );
  return new Date(Date.now() + backoffSeconds * 1000);
}

// Result of a failReviewJob() call: `applied: false` means the ownership
// guard matched zero rows — i.e. this attempt had already been superseded
// (e.g. by stale-job recovery reclaiming the job and a newer attempt already
// mutating its state) — so the call was a safe, benign no-op rather than an
// error. Callers that only care about "did this succeed" can ignore the
// distinction; callers that want to observe/log a lost race can check it.
export type FailReviewJobResult = { applied: boolean };

// Transitions an already-claimed ReviewJob out of RUNNING after a failed
// execution attempt. `job` must be the row returned by claimNextReviewJob()
// (or at least its id/attempts/maxAttempts/lockedBy) — attempts has ALREADY
// been incremented at claim time, so this function only reads it, it never
// increments it again.
//
// Ownership-guarded: the update only applies WHERE id = job.id AND
// status = 'RUNNING' AND lockedBy = job.lockedBy AND attempts = job.attempts
// — the full claimed-attempt identity captured at claim time, not just
// lockedBy alone (two different attempts by the same workerId must still be
// distinguishable). This prevents a superseded worker (e.g. one whose job
// was already reclaimed by recoverStaleReviewJobs() and re-claimed by a
// newer attempt) from requeuing/failing/dead-lettering a NEWER attempt's
// state. If the guard matches zero rows, this is treated as ownership
// already lost — a benign no-op, not an error — since the newer attempt
// already owns whatever valid state exists for this job.
export async function failReviewJob(
  job: Pick<ReviewJob, "id" | "attempts" | "maxAttempts" | "lockedBy">,
  errorMessage: string,
  retryable: boolean
): Promise<FailReviewJobResult> {
  const ownershipWhere = {
    id: job.id,
    status: "RUNNING" as const,
    lockedBy: job.lockedBy,
    attempts: job.attempts,
  };

  if (retryable && job.attempts < job.maxAttempts) {
    const { count } = await db.reviewJob.updateMany({
      where: ownershipWhere,
      data: {
        status: "QUEUED",
        lastError: errorMessage,
        lockedAt: null,
        lockedBy: null,
        startedAt: null,
        availableAt: computeBackoffAvailableAt(job.attempts),
      },
    });
    return { applied: count > 0 };
  }

  const { count } = await db.reviewJob.updateMany({
    where: ownershipWhere,
    data: {
      status: retryable ? "DEAD_LETTER" : "FAILED",
      lastError: errorMessage,
      completedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
    },
  });
  return { applied: count > 0 };
}

// ---------------------------------------------------------------------------
// Stale RUNNING job recovery
// ---------------------------------------------------------------------------
//
// A worker can die (crash, redeploy, OOM, etc.) mid-attempt without ever
// calling persistReviewResultAndCompleteJob() or failReviewJob() for the job
// it had claimed, leaving that ReviewJob stuck in RUNNING forever with no
// natural path back to QUEUED/DEAD_LETTER. This sweep finds RUNNING jobs
// whose lockedAt is older than a stale threshold and reuses failReviewJob()'s
// EXISTING QUEUED/DEAD_LETTER transition logic to recover them — no new
// transition logic, no heartbeat/lease schema field, just the existing
// lockedAt column.
//
// Threshold rationale: neither the Anthropic client construction nor the
// per-request client.messages.create() call in lib/ai/reviewer.ts passes an
// explicit `timeout`. The installed @anthropic-ai/sdk's default per-request
// timeout is 10 minutes (client.d.ts: "@param {number} [opts.timeout=10
// minutes]"), but that same file documents that request timeouts are RETRIED
// by default (maxRetries defaults to 2): "Note that request timeouts are
// retried by default, so in a worst-case scenario you may wait much longer
// than this timeout before the promise succeeds or fails." Worst case here
// is roughly 3 attempts * 10 minutes = ~30 minutes before runReview() itself
// gives up — not a safely-bounded number to derive a stale threshold from.
// Since there is no explicit, safely-bounded project-level timeout, and the
// ownership-fencing guard in failReviewJob() already makes a stale sweep
// incorrectly reclaiming a still-legitimately-running job a performance/UX
// cost (an unnecessary retry) rather than a correctness risk, this uses a
// deliberately generous fixed 45-minute default — biased toward not falsely
// reclaiming a legitimate expensive review — rather than deriving one from
// the SDK's effectively-unbounded-feeling worst case. Actual production
// latency/observability can justify tightening this later.
const STALE_THRESHOLD_MS = 45 * 60 * 1000;

export type StaleRecoveryOutcome = {
  jobId: string;
  applied: boolean;
};

// Detects candidate stale-RUNNING rows via a raw `SELECT ... FOR UPDATE SKIP
// LOCKED`, matching claimNextReviewJob()'s existing raw-SQL pattern in this
// file, then transitions each one via the EXISTING, ownership-guarded
// failReviewJob() (Task 1). This is belt-and-suspenders, not a replacement
// for the ownership guard: this single SELECT runs in its own
// implicitly-committed statement (it is not wrapped in an explicit
// interactive transaction spanning through the subsequent failReviewJob()
// update), so the row lock it takes is released as soon as the SELECT
// itself completes — it only reduces the odds of two concurrent sweeps both
// picking the same row in the same instant. The actual correctness
// guarantee — that only one of two racing transitions for the same job ever
// applies — comes from failReviewJob()'s ownership-guarded update, which
// naturally no-ops (applied: false) for whichever sweep loses the race.
export async function recoverStaleReviewJobs(
  staleThresholdMs: number = STALE_THRESHOLD_MS
): Promise<StaleRecoveryOutcome[]> {
  const cutoff = new Date(Date.now() - staleThresholdMs);

  const staleJobs = await db.$queryRaw<
    Array<Pick<ReviewJob, "id" | "attempts" | "maxAttempts" | "lockedBy">>
  >(Prisma.sql`
    SELECT "id", "attempts", "maxAttempts", "lockedBy"
    FROM "review_jobs"
    WHERE "status" = 'RUNNING'
      AND "lockedAt" < ${cutoff}
    FOR UPDATE SKIP LOCKED
  `);

  const minutes = Math.round(staleThresholdMs / 60000);
  const outcomes: StaleRecoveryOutcome[] = [];

  for (const job of staleJobs) {
    const result = await failReviewJob(
      job,
      `Job abandoned: no completion after ${minutes} minutes, worker presumed dead`,
      true
    );
    outcomes.push({ jobId: job.id, applied: result.applied });
  }

  return outcomes;
}
