// Pure helpers for the client-side review job status poller
// (app/(dashboard)/submissions/[id]/_components/review-job-status.tsx). Kept
// dependency-free (no Prisma import) so this stays safe to bundle into a
// client component, and pure so it's unit-testable without any
// DOM/browser-timing test infrastructure.

export type ReviewJobStatusValue =
  | "QUEUED"
  | "RUNNING"
  | "SUCCEEDED"
  | "FAILED"
  | "DEAD_LETTER";

// What the poller should do next for a given job status.
//  - "poll": keep polling on the usual cadence.
//  - "refresh": stop polling permanently, ask the server component to
//    re-render (it will pick up the newly persisted Review).
//  - "fail": stop polling permanently, surface the generic failure message
//    and also ask the server component to re-render (so the Request Review
//    button's server-derived disabled state clears).
export type PollAction = "poll" | "refresh" | "fail";

export function getPollAction(status: ReviewJobStatusValue): PollAction {
  switch (status) {
    case "QUEUED":
    case "RUNNING":
      return "poll";
    case "SUCCEEDED":
      return "refresh";
    case "FAILED":
    case "DEAD_LETTER":
      return "fail";
  }
}

export const REVIEW_FAILED_MESSAGE =
  "Review couldn't be completed. Please try again.";

// Text to render for a given status. Never exposes queue internals (job
// ids, attempts, worker ids, timestamps, raw error text). Returns null for
// SUCCEEDED since the component is about to unmount once the parent
// re-renders without an active job.
export function getPollDisplayText(status: ReviewJobStatusValue): string | null {
  switch (status) {
    case "QUEUED":
      return "Queued";
    case "RUNNING":
      return "Reviewing…";
    case "FAILED":
    case "DEAD_LETTER":
      return REVIEW_FAILED_MESSAGE;
    case "SUCCEEDED":
      return null;
  }
}
