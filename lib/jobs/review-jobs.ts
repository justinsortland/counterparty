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

// Transitions an already-claimed ReviewJob out of RUNNING after a failed
// execution attempt. `job` must be the row returned by claimNextReviewJob()
// (or at least its id/attempts/maxAttempts) — attempts has ALREADY been
// incremented at claim time, so this function only reads it, it never
// increments it again.
export async function failReviewJob(
  job: Pick<ReviewJob, "id" | "attempts" | "maxAttempts">,
  errorMessage: string,
  retryable: boolean
): Promise<ReviewJob> {
  if (retryable && job.attempts < job.maxAttempts) {
    return db.reviewJob.update({
      where: { id: job.id },
      data: {
        status: "QUEUED",
        lastError: errorMessage,
        lockedAt: null,
        lockedBy: null,
        startedAt: null,
        availableAt: computeBackoffAvailableAt(job.attempts),
      },
    });
  }

  return db.reviewJob.update({
    where: { id: job.id },
    data: {
      status: retryable ? "DEAD_LETTER" : "FAILED",
      lastError: errorMessage,
      completedAt: new Date(),
      lockedAt: null,
      lockedBy: null,
    },
  });
}
