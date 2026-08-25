/**
 * Review worker process entrypoint.
 *
 * Usage:
 *   npm run worker
 *
 * Polls for queued ReviewJob rows and processes them one at a time via
 * lib/jobs/review-worker.ts's runReviewWorker(). Send SIGINT/SIGTERM for a
 * graceful shutdown: no new job is claimed, but an in-flight job is allowed
 * to finish before the process exits.
 */

import { randomUUID } from "node:crypto";
import { runReviewWorker } from "../lib/jobs/review-worker";

async function main(): Promise<void> {
  const workerId = `review-worker-${randomUUID()}`;
  const controller = new AbortController();

  const shutdown = () => controller.abort();
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.log(`Review worker ${workerId} starting`);

  await runReviewWorker({ workerId, signal: controller.signal });

  console.log(`Review worker ${workerId} stopped`);
}

main().catch((err) => {
  console.error("[review-worker] fatal error:", err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
