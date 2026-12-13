import type { IssueSeverity, SubmissionStatus } from "@prisma/client";

export type CriticalIssueSource = {
  status: SubmissionStatus;
  reviews: { revisionNumber: number; issues: { severity: IssueSeverity }[] }[];
};

// Reviews are append-only, so an issue fixed in a later revision still exists
// on the earlier one. Only each submission's latest revision is current.
export function countOpenCriticalIssues(submissions: CriticalIssueSource[]): number {
  let count = 0;
  for (const { status, reviews } of submissions) {
    if (status !== "NEEDS_REVISION" || reviews.length === 0) continue;
    const latest = reviews.reduce((a, b) => (b.revisionNumber > a.revisionNumber ? b : a));
    count += latest.issues.filter((i) => i.severity === "CRITICAL").length;
  }
  return count;
}
