import { db } from "@/lib/db";
import { Prisma } from "@prisma/client";
import type { PermitType, ProjectType, ReviewJob, SubmissionStatus } from "@prisma/client";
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
  // The `id`/`version` of the ReviewProfile actually selected and used for
  // THIS review execution (see lib/ai/review-profiles.ts) — passed through
  // as data from the caller's own selectProfile() call (the same profile
  // object used to build the ReviewInput passed to runReview()). Never
  // re-derived here by re-selecting a profile from current Submission state
  // — persistReviewCore() below must persist exactly what was passed in.
  reviewProfileId: string;
  reviewProfileVersion: string;
  // The id/version of the jurisdiction rule pack (lib/rules/select-pack.ts's
  // selectRulePack()) actually supplied to THIS specific runReview() call —
  // mirroring reviewProfileId/reviewProfileVersion above: passed through as
  // data from the caller, never re-derived here. null when no rule pack
  // applied to this review's jurisdiction/profile. Optional (defaults to
  // null below) purely so pre-existing call sites/tests that predate this
  // commit's rule-pack wiring keep compiling unchanged; the one real
  // production caller (lib/jobs/process-review-job.ts) always passes both
  // explicitly.
  rulePackId?: string | null;
  rulePackVersion?: string | null;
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
  const {
    workspaceId,
    submissionId,
    submission,
    result,
    reviewProfileId,
    reviewProfileVersion,
    rulePackId = null,
    rulePackVersion = null,
  } = params;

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
              reviewProfileId,
              reviewProfileVersion,
              rulePackId,
              rulePackVersion,
              rawPayload: result.rawPayload,
              verdict: result.verdict,
              summary: result.summary,
              missingDocs: result.missingDocs,
              issues: {
                // `evidence` is the resolved EvidenceItem[] snapshot runReview()
                // attached per issue (lib/ai/reviewer.ts) — server-catalog data
                // only, never raw evidenceRefs strings and never free-form model
                // text. Defaults to [] when a result predates/bypasses evidence
                // resolution (e.g. MOCK_REVIEWER), matching the column default
                // for historical rows.
                // remediation (Commit 1 of the remediation milestone): a
                // valid remediation maps its three fields to the three
                // parallel nullable columns; `remediation: null` (or a
                // result predating this field) maps all three to null —
                // never partially populated by this write path.
                create: result.issues.map((issue) => ({
                  severity: issue.severity,
                  category: issue.category,
                  description: issue.description,
                  codeReference: issue.codeReference,
                  evidence: (issue.evidence ?? []) as Prisma.InputJsonValue,
                  remediationActionType: issue.remediation?.actionType ?? null,
                  remediationAction: issue.remediation?.action ?? null,
                  remediationTarget: issue.remediation?.target ?? null,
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

// Thrown when the ownership-guarded SUCCEEDED transition (below) matches
// zero rows — i.e. this claimed attempt (id + RUNNING + lockedBy + attempts,
// all captured at claim time) has been superseded by a newer attempt, most
// likely because stale-job recovery (recoverStaleReviewJobs()) reclaimed the
// job out from under a worker that was actually still alive and about to
// finish. Thrown INSIDE the transaction callback so the whole transaction —
// including the Review/ReviewIssue/Submission writes staged earlier in the
// same callback — rolls back. Deliberately not a PrismaClientKnownRequestError
// with code P2034, so persistReviewCore()'s serialization-conflict retry
// loop never catches or retries it; it propagates on the first occurrence.
export class ReviewJobOwnershipLostError extends Error {
  constructor(jobId: string) {
    super(
      `ReviewJob ${jobId} ownership lost before it could be marked SUCCEEDED — this attempt was superseded by a newer attempt. Rolling back the entire transaction.`
    );
    this.name = "ReviewJobOwnershipLostError";
  }
}

export type ReviewJobOwnership = Pick<ReviewJob, "id" | "lockedBy" | "attempts">;

// Worker-path wrapper: performs the same Review/ReviewIssue/Submission
// writes as persistReviewResult(), plus transitions the associated
// ReviewJob to SUCCEEDED, all atomically in one SERIALIZABLE transaction.
//
// `job` must carry the ownership identity captured at claim time (id,
// lockedBy, attempts) — the SUCCEEDED transition is ownership-guarded on
// all three (plus status = RUNNING) so a superseded attempt can never mark
// a newer attempt's job SUCCEEDED. See ReviewJobOwnershipLostError above for
// what happens when the guard misses.
export async function persistReviewResultAndCompleteJob(
  params: PersistReviewResultParams,
  job: ReviewJobOwnership
): Promise<void> {
  await persistReviewCore(params, async (tx) => {
    const { count } = await tx.reviewJob.updateMany({
      where: {
        id: job.id,
        status: "RUNNING",
        lockedBy: job.lockedBy,
        attempts: job.attempts,
      },
      data: {
        status: "SUCCEEDED",
        completedAt: new Date(),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });

    if (count === 0) {
      throw new ReviewJobOwnershipLostError(job.id);
    }
  });
}
