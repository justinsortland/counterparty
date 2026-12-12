import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceId } from "@/lib/workspace";
import { db } from "@/lib/db";
import { buttonVariants } from "@/lib/button-variants";
import { DashboardView } from "@/components/submissions/dashboard-view";

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

async function getDashboardData(workspaceId: string) {
  const [
    activeCount,
    needsRevisionCount,
    openCriticalCount,
    needsAttentionSubmissions,
    recentSubmissions,
    recentReviews,
  ] = await Promise.all([
    // Active = DRAFT + NEEDS_REVISION (excludes REVIEWED)
    db.submission.count({
      where: { workspaceId, status: { in: ["DRAFT", "NEEDS_REVISION"] } },
    }),
    db.submission.count({
      where: { workspaceId, status: "NEEDS_REVISION" },
    }),
    // CRITICAL issues scoped to reviews on submissions currently NEEDS_REVISION.
    // Avoids counting stale issues from submissions that have since been resolved.
    db.reviewIssue.count({
      where: {
        severity: "CRITICAL",
        review: { workspaceId, submission: { status: "NEEDS_REVISION" } },
      },
    }),
    db.submission.findMany({
      where: { workspaceId, status: "NEEDS_REVISION" },
      orderBy: { updatedAt: "desc" },
      take: 5,
      select: {
        id: true,
        title: true,
        address: true,
        updatedAt: true,
        reviews: {
          orderBy: { createdAt: "desc" },
          take: 1,
          select: {
            verdict: true,
            issues: { select: { severity: true } },
          },
        },
      },
    }),
    db.submission.findMany({
      where: { workspaceId },
      orderBy: { updatedAt: "desc" },
      take: 6,
      select: {
        id: true,
        title: true,
        permitType: true,
        status: true,
        updatedAt: true,
        _count: { select: { reviews: true } },
      },
    }),
    db.review.findMany({
      where: { workspaceId },
      orderBy: { createdAt: "desc" },
      take: 5,
      select: {
        id: true,
        revisionNumber: true,
        verdict: true,
        createdAt: true,
        submission: { select: { id: true, title: true } },
        issues: { select: { severity: true } },
      },
    }),
  ]);

  return {
    activeCount,
    needsRevisionCount,
    openCriticalCount,
    needsAttentionSubmissions,
    recentSubmissions,
    recentReviews,
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function DashboardPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const workspaceId = await getWorkspaceId(user.id);
  const data = await getDashboardData(workspaceId);

  return (
    <DashboardView
      data={data}
      headerAction={
        <Link
          href="/submissions/new"
          className={buttonVariants({ size: "sm" })}
        >
          + New Submission
        </Link>
      }
      emptySubmissionsAction={
        <Link
          href="/submissions/new"
          className="mt-2 inline-block text-sm text-zinc-500 underline underline-offset-4 hover:text-zinc-700"
        >
          Create your first submission
        </Link>
      }
    />
  );
}
