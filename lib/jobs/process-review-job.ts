import { db } from "@/lib/db";
import { APIError } from "@anthropic-ai/sdk";
import type { ArtifactExtraction, ReviewJob } from "@prisma/client";
import { runReview, buildReviewInput, ReviewParseError } from "@/lib/ai/reviewer";
// Type-only import — erased at compile time, no runtime dependency (see the
// same note on this import in lib/ai/reviewer.ts).
import type { ExtractedChunk, ExtractedPage } from "@/lib/documents/extract-pdf";
import { selectProfile, REVIEW_PROFILES_VERSION } from "@/lib/ai/review-profiles";
import { selectRulePack } from "../rules/select-pack";
import { persistReviewResultAndCompleteJob } from "@/lib/reviews/persist-review";
import { failReviewJob } from "@/lib/jobs/review-jobs";
import { ensureArtifactExtraction } from "@/lib/documents/ensure-artifact-extraction";

type ErrorClassification = { retryable: boolean; message: string };

// Structural validator for a cached ArtifactExtraction row's persisted
// `pages` Json column — confirms it actually matches ExtractedPage[]'s shape
// (lib/documents/extract-pdf.ts) before it is trusted as reviewer-facing
// evidence-catalog input. ensureArtifactExtraction() always returns a row
// whose parserName/parserVersion already match the CURRENT parser constants
// (see that module: a stale-version row is re-extracted/replaced before it's
// ever returned), so no separate parser-version check is needed here — only
// status and JSON shape. Returns undefined (never throws) for anything that
// doesn't structurally match, or for a non-SUCCEEDED row; callers treat
// undefined the same as "no extraction available" for evidence-catalog
// purposes. Exported for testability only (see the export-site comment
// convention in lib/ai/reviewer.ts) — never logs the actual pages content.
export function extractedPagesFromRow(
  row: Pick<ArtifactExtraction, "status" | "pages"> | null | undefined
): ExtractedPage[] | undefined {
  if (!row || row.status !== "SUCCEEDED" || row.pages == null || !Array.isArray(row.pages)) {
    return undefined;
  }

  const pages: ExtractedPage[] = [];
  for (const rawPage of row.pages) {
    if (!rawPage || typeof rawPage !== "object") return undefined;
    const p = rawPage as Record<string, unknown>;
    if (typeof p.pageNumber !== "number" || !Array.isArray(p.chunks)) return undefined;

    const chunks: ExtractedChunk[] = [];
    for (const rawChunk of p.chunks) {
      if (!rawChunk || typeof rawChunk !== "object") return undefined;
      const c = rawChunk as Record<string, unknown>;
      if (typeof c.index !== "number" || typeof c.text !== "string") return undefined;
      chunks.push({ index: c.index, text: c.text });
    }
    pages.push({ pageNumber: p.pageNumber, chunks });
  }
  return pages;
}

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
    // Same (jurisdiction, profile.id) pair used to build the ReviewInput
    // passed to runReview() below (via buildReviewInput()/buildEvidenceCatalog()
    // in lib/ai/reviewer.ts, which independently calls selectRulePack() the
    // same way) — computed once here so the Review row's rulePackId/
    // rulePackVersion provenance always reflects the pack actually supplied
    // to THIS specific model call, never re-derived after the fact. null
    // when no pack applies to this jurisdiction/profile.
    const rulePack = selectRulePack(submission.jurisdiction, profile.id);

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
    // Commit 2: a successful (status SUCCEEDED, structurally valid) cached
    // extraction is captured here and threaded onto that artifact's
    // ArtifactMeta.extractedPages below, so the reviewer's evidence catalog
    // (lib/ai/reviewer.ts) can build DOCUMENT_EXCERPT evidence from it. An
    // UNAVAILABLE row, or any row that doesn't structurally validate,
    // contributes nothing here — that artifact still gets its existing
    // ARTIFACT metadata evidence, just no excerpts.
    const extractedPagesByArtifactId = new Map<string, ExtractedPage[]>();
    for (const artifact of submission.artifacts) {
      try {
        const extraction = await ensureArtifactExtraction(artifact);
        const pages = extractedPagesFromRow(extraction);
        if (pages) {
          extractedPagesByArtifactId.set(artifact.id, pages);
        }
      } catch {
        console.error(
          `[process-review-job] artifact extraction failed unexpectedly, continuing without it: artifactId=${artifact.id}`
        );
      }
    }

    // Map the real Artifact.id onto ArtifactMeta.artifactId so the evidence
    // catalog (lib/ai/reviewer.ts) can build genuinely stable, DB-backed
    // `artifact:<id>` evidence IDs instead of falling back to positional
    // ones, and thread each artifact's cached extraction (if any) onto
    // ArtifactMeta.extractedPages.
    const submissionForReview = {
      ...submission,
      artifacts: submission.artifacts.map((a) => ({
        artifactId: a.id,
        fileName: a.fileName,
        mimeType: a.mimeType,
        sizeBytes: a.sizeBytes,
        documentLabel: a.documentLabel,
        extractedPages: extractedPagesByArtifactId.get(a.id),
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
        rulePackId: rulePack?.id ?? null,
        rulePackVersion: rulePack?.version ?? null,
      },
      job
    );
  } catch (error) {
    const { retryable, message } = classifyError(error);
    await failReviewJob(job, message, retryable);
  }
}
