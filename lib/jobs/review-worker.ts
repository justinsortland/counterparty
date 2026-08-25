import { claimNextReviewJob, recoverStaleReviewJobs } from "@/lib/jobs/review-jobs";
import { processReviewJob } from "@/lib/jobs/process-review-job";

const IDLE_SLEEP_MS = 5_000;
const ERROR_BACKOFF_MS = 5_000;
const STALE_RECOVERY_INTERVAL_MS = 5 * 60 * 1000;

export type Sleep = (ms: number, signal: AbortSignal) => Promise<void>;

// A setTimeout-based sleep that resolves early if `signal` aborts mid-wait,
// so a shutdown request during the idle/error backoff doesn't force waiting
// out the full delay.
export function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(onTimeout, ms);
    function onTimeout() {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }
    function onAbort() {
      clearTimeout(timer);
      resolve();
    }
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export type RunReviewWorkerOptions = {
  // Stable identity used for every claimNextReviewJob() call made during
  // this call's lifetime. Generate once per process (see scripts/review-worker.ts).
  workerId: string;
  // Shutdown mechanism: once aborted, no new job is claimed. An in-flight
  // processReviewJob() call is always allowed to finish naturally.
  signal: AbortSignal;
  // Injected for testability — production default is a real, interruptible
  // setTimeout-based sleep. Tests can swap this for fake timers or a
  // directly-controllable mock instead of waiting on the real wall clock.
  sleep?: Sleep;
  // Injected clock for tracking the 5-minute periodic stale-recovery
  // interval, so tests can control elapsed time without real delays.
  now?: () => number;
  idleSleepMs?: number;
  errorBackoffMs?: number;
  staleRecoveryIntervalMs?: number;
};

// Single-concurrency polling loop for ReviewJob processing. Never claims a
// second job while a previously-claimed job's processReviewJob() call is
// still in flight.
//
// Loop, per iteration:
//   1. If aborted, stop.
//   2. Run recoverStaleReviewJobs() if the periodic interval has elapsed.
//   3. If aborted (e.g. it fired during the recovery sweep), stop before claiming.
//   4. Claim the next eligible job.
//   5. If claimed: await processReviewJob(job) to completion, then loop.
//   6. If none available: sleep (interruptible by `signal`), then loop.
// Any unexpected error escaping claim/recovery within an iteration is caught,
// logged concisely (no payload/object dumps), and followed by the same
// backoff sleep — so a persistent error (e.g. DB unreachable) can't spin the
// process in a tight retry loop, and never crashes the worker.
export async function runReviewWorker(options: RunReviewWorkerOptions): Promise<void> {
  const {
    workerId,
    signal,
    sleep = abortableSleep,
    now = Date.now,
    idleSleepMs = IDLE_SLEEP_MS,
    errorBackoffMs = ERROR_BACKOFF_MS,
    staleRecoveryIntervalMs = STALE_RECOVERY_INTERVAL_MS,
  } = options;

  await recoverStaleReviewJobs();
  let lastRecoveryAt = now();

  while (!signal.aborted) {
    try {
      if (now() - lastRecoveryAt >= staleRecoveryIntervalMs) {
        await recoverStaleReviewJobs();
        lastRecoveryAt = now();
      }

      if (signal.aborted) {
        break;
      }

      const job = await claimNextReviewJob(workerId);

      if (job) {
        console.log(`[review-worker ${workerId}] claimed job ${job.id}`);
        await processReviewJob(job);
        continue;
      }

      await sleep(idleSleepMs, signal);
    } catch (error) {
      const label = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      console.error(`[review-worker ${workerId}] unexpected error in loop iteration: ${label}`);
      await sleep(errorBackoffMs, signal);
    }
  }
}
