import { db } from "@/lib/db";
import type { PermitType, ProjectType, SubmissionStatus } from "@prisma/client";
import { REVIEW_MODEL, PROMPT_VERSION } from "../ai/reviewer";
import type { ArtifactMeta, ReviewResult } from "../ai/reviewer";

// Plain-data shape of the submission fields snapshotted onto Review when a
// review is persisted. Mirrors what requestReview() previously read directly
// off the loaded Submission.
export type ReviewSubmissionSnapshot = {
  title: string;
  scopeOfWork: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  reviewContext: string | null;
  artifacts: ArtifactMeta[];
};

export type PersistReviewResultParams = {
  workspaceId: string;
  submissionId: string;
  submission: ReviewSubmissionSnapshot;
  result: ReviewResult;
};

// Extracted from the inline revisionNumber calculation + $transaction block
// previously in requestReview(). Behavior preserved exactly, including the
// known race condition: the revision-number count runs OUTSIDE the
// transaction, at default (non-SERIALIZABLE) isolation. That is intentional
// for this commit and is addressed separately later.
export async function persistReviewResult(
  params: PersistReviewResultParams
): Promise<void> {
  const { workspaceId, submissionId, submission, result } = params;

  const existingCount = await db.review.count({ where: { submissionId } });
  const revisionNumber = existingCount + 1;
  console.log("[review] revisionNumber:", revisionNumber);

  const hasCritical = result.issues.some((i) => i.severity === "CRITICAL");
  const newStatus: SubmissionStatus = hasCritical ? "NEEDS_REVISION" : "REVIEWED";
  console.log("[review] newStatus:", newStatus);

  console.log("[review] starting transaction");
  await db.$transaction(async (tx) => {
    await tx.review.create({
      data: {
        workspaceId,
        submissionId,
        revisionNumber,
        snapshotTitle: submission.title,
        snapshotScopeOfWork: submission.scopeOfWork,
        snapshotJurisdiction: submission.jurisdiction,
        snapshotPermitType: submission.permitType,
        snapshotProjectType: submission.projectType,
        snapshotReviewContext: submission.reviewContext,
        snapshotArtifacts: submission.artifacts.map((a) =>
          JSON.stringify({
            fileName: a.fileName,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            documentLabel: a.documentLabel ?? null,
          })
        ),
        modelVersion: REVIEW_MODEL,
        promptVersion: PROMPT_VERSION,
        rawPayload: result.rawPayload,
        verdict: result.verdict,
        summary: result.summary,
        missingDocs: result.missingDocs,
        issues: {
          create: result.issues.map((issue) => ({
            severity: issue.severity,
            category: issue.category,
            description: issue.description,
            codeReference: issue.codeReference,
          })),
        },
      },
    });

    await tx.submission.update({
      where: { id: submissionId },
      data: { status: newStatus },
    });
  });
  console.log("[review] transaction complete");
}
