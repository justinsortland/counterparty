import { db } from "@/lib/db";
import { countOpenCriticalIssues } from "./open-critical-issues";

export async function getOpenCriticalIssueCount(workspaceId: string): Promise<number> {
  const submissions = await db.submission.findMany({
    where: { workspaceId, status: "NEEDS_REVISION" },
    select: {
      status: true,
      // The severity filter belongs on `issues`, never on `reviews`: filtering
      // reviews would skip a clean latest revision and return a stale one.
      reviews: {
        orderBy: { revisionNumber: "desc" },
        take: 1,
        select: {
          revisionNumber: true,
          issues: { where: { severity: "CRITICAL" }, select: { severity: true } },
        },
      },
    },
  });
  return countOpenCriticalIssues(submissions);
}
