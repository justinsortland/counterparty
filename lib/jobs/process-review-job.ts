import { db } from "@/lib/db";
import { APIError } from "@anthropic-ai/sdk";
import type { ReviewJob } from "@prisma/client";
import { runReview, buildReviewInput, ReviewParseError } from "@/lib/ai/reviewer";
import { selectProfile, REVIEW_PROFILES_VERSION } from "@/lib/ai/review-profiles";
import { persistReviewResultAndCompleteJob } from "@/lib/reviews/persist-review";
import { failReviewJob } from "@/lib/jobs/review-jobs";
import { ensureArtifactExtraction } from "@/lib/documents/ensure-artifact-extraction";

type ErrorClassification = { retryable: boolean; message: string };

// Classifies an error surfaced from runReview() (the Anthropic call plus
// response parsing/validation) or from persistReviewResultAndCompleteJob()
// (the atomic persistence write) into a retryable/non-retryable job outcome.
//
// Bias toward retryable for anything ambiguous or unclassified: rate
// limiting (429), connection/timeout errors, 5xx server errors, ambiguous
// 4xx errors, model-output parse/schema failures, and exhausted P2034
// persistence retries are all treated as retryable here. A genuinely
// permanent failure safely exhausts to DEAD_LETTER via failReviewJob's
// attempts-remaining check once maxAttempts is reached — that's a safe,
// bounded outcome, not silent data loss or an infinite loop.
function classifyError(error: unknown): ErrorClassification {
  if (error instanceof APIError) {
    return { retryable: true, message: error.message };
  }

  if (error instanceof ReviewParseError) {
    return { retryable: true, message: error.message };
  }

  if (error instanceof Error) {
    return { retryable: true, message: error.message };
  }

  return { retryable: true, message: String(error) };
}

// Represents ONE execution attempt for ONE already-claimed ReviewJob.
// Claiming the job (via claimNextReviewJob()) is the caller's responsibility
// — this function assumes `job` is already RUNNING and owned by the caller.
export async function processReviewJob(job: ReviewJob): Promise<void> {
  const submission = await db.submission.findUnique({
    where: { id: job.submissionId },
    select: {
      id: true,
      workspaceId: true,
      title: true,
      address: true,
      jurisdiction: true,
      permitType: true,
      projectType: true,
      scopeOfWork: true,
      reviewContext: true,
      artifacts: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          fileName: true,
          mimeType: true,
          sizeBytes: true,
          documentLabel: true,
          storagePath: true,
        },
      },
    },
  });

  if (!submission) {
    await failReviewJob(job, `Submission ${job.submissionId} not found`, false);
    return;
  }

  try {
    const profile = selectProfile(submission.permitType, submission.projectType);

    // Phase 2: ensure a cached text-extraction result exists for each PDF
    // artifact before building the review input. One artifact's extraction
    // failing/throwing unexpectedly must never fail the whole ReviewJob —
    // each attempt is caught and continued past independently, logging only
    // safe metadata (artifact ID, never content or raw error text). Known,
    // bounded extraction-failure categories (e.g. no text layer, encrypted)
    // are already handled inside ensureArtifactExtraction() itself and
    // persisted as UNAVAILABLE without throwing; only a genuinely
    // unexpected error (e.g. a storage download failure) reaches this catch.
    //
    // This commit does NOT pass any extracted content into
    // buildReviewInput()/runReview() below — the evidence catalog built
    // there remains the existing metadata-only catalog, completely
    // unchanged. Extraction is made available/cached here for a future
    // commit to consume.
    for (const artifact of submission.artifacts) {
      try {
        await ensureArtifactExtraction(artifact);
      } catch {
        console.error(
          `[process-review-job] artifact extraction failed unexpectedly, continuing without it: artifactId=${artifact.id}`
        );
      }
    }

    // Map the real Artifact.id onto ArtifactMeta.artifactId so the evidence
    // catalog (lib/ai/reviewer.ts) can build genuinely stable, DB-backed
    // `artifact:<id>` evidence IDs instead of falling back to positional ones.
    const submissionForReview = {
      ...submission,
      artifacts: submission.artifacts.map((a) => ({
        artifactId: a.id,
        fileName: a.fileName,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        documentLabel: a.documentLabel,
      })),
    };
    const input = buildReviewInput(submissionForReview, profile);
    const result = await runReview(input);

    await persistReviewResultAndCompleteJob(
      {
        workspaceId: submission.workspaceId,
        submissionId: submission.id,
        submission: submissionForReview,
        result,
        // Same `profile` object used to build the ReviewInput passed to
        // runReview() above — not re-derived here.
        reviewProfileId: profile.id,
        reviewProfileVersion: REVIEW_PROFILES_VERSION,
      },
      job
    );
  } catch (error) {
    const { retryable, message } = classifyError(error);
    await failReviewJob(job, message, retryable);
  }
}
