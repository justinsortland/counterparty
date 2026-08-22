import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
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

const MAX_SERIALIZABLE_ATTEMPTS = 3;

function isSerializationConflict(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2034";
}

// Shared internal core for both the synchronous request-review path and the
// worker job-completion path — no duplicated Review/ReviewIssue/Submission
// write logic between them.
//
// Runs everything inside a single SERIALIZABLE transaction. Critically, the
// revisionNumber count now happens INSIDE this transaction (previously it
// ran outside, at default isolation, which was a known race between
// concurrent reviews for the same submission). SERIALIZABLE isolation means
// Postgres will abort one of two concurrent transactions racing on the same
// submissionId with a serialization failure (Prisma error code P2034)
// instead of allowing both to compute the same revisionNumber.
//
// `onCommit`, if supplied, runs as one additional write inside the SAME
// transaction, after the Submission update. This is how
// persistReviewResultAndCompleteJob() atomically flips the associated
// ReviewJob to SUCCEEDED alongside the Review/ReviewIssue/Submission writes.
// It is intentionally not exposed as a parameter on either PUBLIC function —
// only the internal core and the job-completing wrapper know about it.
async function persistReviewCore(
  params: PersistReviewResultParams,
  onCommit?: (tx: Prisma.TransactionClient) => Promise<void>
): Promise<void> {
  const { workspaceId, submissionId, submission, result } = params;

  const hasCritical = result.issues.some((i) => i.severity === "CRITICAL");
  const newStatus: SubmissionStatus = hasCritical ? "NEEDS_REVISION" : "REVIEWED";
  console.log("[review] newStatus:", newStatus);

  for (let attempt = 1; attempt <= MAX_SERIALIZABLE_ATTEMPTS; attempt++) {
    console.log(`[review] starting transaction — attempt ${attempt}/${MAX_SERIALIZABLE_ATTEMPTS}`);
    try {
      await db.$transaction(
        async (tx) => {
          const existingCount = await tx.review.count({ where: { submissionId } });
          const revisionNumber = existingCount + 1;
          console.log("[review] revisionNumber:", revisionNumber);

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

          if (onCommit) {
            await onCommit(tx);
          }
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
      );
      console.log("[review] transaction complete");
      return;
    } catch (error) {
      if (isSerializationConflict(error) && attempt < MAX_SERIALIZABLE_ATTEMPTS) {
        console.log(
          `[review] SERIALIZABLE conflict (P2034) on attempt ${attempt}/${MAX_SERIALIZABLE_ATTEMPTS} — retrying`
        );
        continue;
      }
      throw error;
    }
  }
}

// Extracted from the inline revisionNumber calculation + $transaction block
// previously in requestReview(). Same external signature/behavior as before
// — the revision race fix (moving the count inside the transaction) is an
// internal implementation detail of persistReviewCore().
export async function persistReviewResult(params: PersistReviewResultParams): Promise<void> {
  await persistReviewCore(params);
}

// Worker-path wrapper: performs the same Review/ReviewIssue/Submission
// writes as persistReviewResult(), plus transitions the associated
// ReviewJob to SUCCEEDED, all atomically in one SERIALIZABLE transaction.
export async function persistReviewResultAndCompleteJob(
  params: PersistReviewResultParams,
  jobId: string
): Promise<void> {
  await persistReviewCore(params, async (tx) => {
    await tx.reviewJob.update({
      where: { id: jobId },
      data: {
        status: "SUCCEEDED",
        completedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
  });
}
