import { cache } from "react";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { resolveRevNums } from "@/lib/reviews/resolve-rev-nums";
import { CompareView } from "@/components/submissions/compare-view";
import { formatDateLong } from "@/components/submissions/presentation";

// ---------------------------------------------------------------------------
// Data — cached so generateMetadata and the page share one DB round-trip
// ---------------------------------------------------------------------------

const getCompareData = cache(async (id: string) => {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const workspaceId = await bootstrapWorkspace(user.id, user.email!, user.user_metadata?.name);

  return db.submission.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      title: true,
      reviews: {
        orderBy: { revisionNumber: "desc" },
        select: {
          revisionNumber: true,
          verdict: true,
          summary: true,
          missingDocs: true,
          snapshotArtifacts: true,
          createdAt: true,
          issues: {
            orderBy: { severity: "asc" },
            select: {
              severity: true,
              category: true,
              description: true,
              codeReference: true,
              evidence: true,
              remediationActionType: true,
              remediationAction: true,
              remediationTarget: true,
            },
          },
        },
      },
    },
  });
});

// ---------------------------------------------------------------------------
// Metadata — sets <title> used as the browser's default PDF filename
// ---------------------------------------------------------------------------

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const { from: rawFrom, to: rawTo } = await searchParams;

  const submission = await getCompareData(id);
  if (!submission || submission.reviews.length < 2) return { title: "Compare Revisions" };

  const sortedRevNums = submission.reviews.map((r) => r.revisionNumber);
  const { fromRevNum, toRevNum } = resolveRevNums(rawFrom, rawTo, sortedRevNums);

  return {
    title: `${submission.title} \u2013 Revision ${fromRevNum} vs. Revision ${toRevNum} \u2013 ${formatDateLong(new Date())}`,
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function ComparePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const { id } = await params;
  const { from: rawFrom, to: rawTo } = await searchParams;

  const submission = await getCompareData(id);
  if (!submission) redirect("/submissions");
  if (submission.reviews.length < 2) redirect(`/submissions/${id}`);

  const sortedRevNums = submission.reviews.map((r) => r.revisionNumber);
  const { fromRevNum, toRevNum } = resolveRevNums(rawFrom, rawTo, sortedRevNums);

  return (
    <CompareView
      submission={submission}
      fromRevNum={fromRevNum}
      toRevNum={toRevNum}
      generatedAt={new Date()}
    />
  );
}
