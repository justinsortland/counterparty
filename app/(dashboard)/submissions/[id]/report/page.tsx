import { cache } from "react";
import { redirect } from "next/navigation";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { ReportView } from "@/components/submissions/report-view";

// ---------------------------------------------------------------------------
// Data — cached so generateMetadata and the page share one DB round-trip
// ---------------------------------------------------------------------------

const getReportData = cache(async (id: string) => {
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
      address: true,
      jurisdiction: true,
      permitType: true,
      projectType: true,
      scopeOfWork: true,
      resolvedJurisdictionId: true,
      resolutionStatus: true,
      // Server-controlled geographic applicability facts (Commit 3 —
      // Coastal Zone gating closeout) — see the submission detail page's
      // identical query comment for the fail-closed UNKNOWN contract.
      applicabilityFacts: {
        select: { factKey: true, factValue: true, source: true },
      },
      // Latest review only — explicit descending order by revisionNumber
      reviews: {
        orderBy: { revisionNumber: "desc" },
        take: 1,
        select: {
          revisionNumber: true,
          verdict: true,
          summary: true,
          missingDocs: true,
          snapshotArtifacts: true,
          createdAt: true,
          // Authoritative multi-pack provenance (multi-pack provenance
          // milestone) — ordered explicitly by `position`, never relying on
          // relation insertion order. See lib/reviews/format-review-
          // provenance.ts's formatRulePacksLabel(); the legacy singular
          // rulePackId/rulePackVersion mirror is deliberately NOT read here.
          rulePacks: {
            orderBy: { position: "asc" },
            select: { rulePackId: true, rulePackVersion: true, position: true },
          },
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
// Metadata — sets <title> which becomes the browser's default PDF filename
// ---------------------------------------------------------------------------

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const submission = await getReportData(id);
  const review = submission?.reviews[0];
  if (!submission || !review) return { title: "Review Report" };

  const reviewDate = new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(review.createdAt);

  return {
    title: `${submission.title} \u2013 Revision ${review.revisionNumber} \u2013 ${reviewDate}`,
  };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function ReportPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const submission = await getReportData(id);
  if (!submission) redirect("/submissions");

  const latestReview = submission.reviews[0];
  if (!latestReview) redirect(`/submissions/${id}`);

  return (
    <ReportView submission={submission} review={latestReview} generatedAt={new Date()} />
  );
}
