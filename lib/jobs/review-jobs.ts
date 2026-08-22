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
