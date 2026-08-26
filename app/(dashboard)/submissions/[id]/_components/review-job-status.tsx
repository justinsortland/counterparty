"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { getReviewJobStatus } from "@/lib/actions/review";
import {
  getPollAction,
  getPollDisplayText,
  type ReviewJobStatusValue,
} from "@/lib/reviews/poll-status";

const POLL_INTERVAL_MS = 3000;

// Renders the live status of one active ReviewJob and polls it until it
// reaches a terminal state. Only mounted by the parent server page while the
// latest job for a submission is QUEUED/RUNNING (see page.tsx) — never for
// old terminal jobs on an ordinary page load.
//
// Lifecycle notes (see also the polling loop below):
//  - Exactly one polling chain per mount: the effect below owns a single
//    recursive setTimeout chain — no setInterval, no chance of two chains
//    overlapping from re-renders. It only restarts if submissionId/jobId
//    change (a genuinely new job to track) or the router instance changes
//    (stable in practice under the app router), never on unrelated
//    re-renders such as the status/failureMessage state updates below.
//  - Cleanup guards against post-unmount state updates with a `cancelled`
//    flag closed over by the poll loop (checked after every await), not
//    just clearTimeout — an in-flight server-action call can still resolve
//    after unmount, and clearTimeout alone doesn't stop that continuation.
//  - No overlapping requests: the next poll is only scheduled after the
//    previous one resolves (recursive setTimeout, not setInterval), so a
//    slow poll can never stack behind another in-flight one.
//  - Terminal states (SUCCEEDED/FAILED/DEAD_LETTER) stop scheduling further
//    polls permanently.
//  - A transient error from the getReviewJobStatus() call itself (network
//    blip, etc.) is NOT treated as job failure — it's swallowed and this
//    tick is skipped, with the next poll still scheduled on the normal ~3s
//    cadence (no tight-loop retry).
export function ReviewJobStatusView({
  submissionId,
  jobId,
  initialStatus,
}: {
  submissionId: string;
  jobId: string;
  initialStatus: ReviewJobStatusValue;
}) {
  const router = useRouter();

  const [status, setStatus] = useState<ReviewJobStatusValue>(initialStatus);
  // Deliberately local, not lifted to the parent: once a FAILED/DEAD_LETTER
  // tick fires, we still call router.refresh() so the server re-evaluates
  // the active-job status and the Request Review button re-enables. That
  // refresh re-renders the parent without an active job, which unmounts
  // this component — so this message is visible only briefly (a "flash"),
  // then disappears as the parent stops rendering this component. That's an
  // intentional, minimal tradeoff (per scope) over adding global/context
  // state just to keep the message visible post-refresh.
  const [failureMessage, setFailureMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;

    async function poll() {
      let result: Awaited<ReturnType<typeof getReviewJobStatus>> | undefined;
      try {
        result = await getReviewJobStatus(submissionId, jobId);
      } catch {
        // Transient read error — skip this tick, retry on the next
        // scheduled poll. Nothing sensitive to log.
        result = undefined;
      }

      if (cancelled) return;

      if (!result) {
        // Transient error, or the job/submission was reported not-found
        // (e.g. a momentary auth hiccup) — treat the same way: skip this
        // tick and keep polling on the normal cadence rather than assuming
        // failure.
        timeoutId = setTimeout(poll, POLL_INTERVAL_MS);
        return;
      }

      setStatus(result.status);

      const action = getPollAction(result.status);

      if (action === "poll") {
        timeoutId = setTimeout(poll, POLL_INTERVAL_MS);
        return;
      }

      if (action === "refresh") {
        router.refresh();
        return;
      }

      // action === "fail"
      setFailureMessage(getPollDisplayText(result.status));
      router.refresh();
    }

    timeoutId = setTimeout(poll, POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [submissionId, jobId, router]);

  if (failureMessage) {
    return (
      <span className="text-xs font-medium text-red-600">{failureMessage}</span>
    );
  }

  const text = getPollDisplayText(status);
  if (!text) return null;

  return <span className="text-xs font-medium text-zinc-500">{text}</span>;
}
