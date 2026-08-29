import { describe, it, expect, vi, beforeEach } from "vitest";
import { APIError } from "@anthropic-ai/sdk";

// ---------------------------------------------------------------------------
// processReviewJob() loads the Submission via db.submission.findUnique(),
// selects a profile, builds the review input, calls runReview(), and either
// persists via persistReviewResultAndCompleteJob() (success) or classifies
// the failure and calls failReviewJob() (any failure).
//
// Collaborators are mocked so no real DB / Anthropic call happens, following
// the established convention in lib/reviews/__tests__/persist-review.test.ts
// and lib/jobs/__tests__/review-jobs.test.ts (this codebase's test setup has
// no path-alias resolution configured for Vitest, so any module reached via
// an "@/..." import must be fully mocked rather than partially mocked via
// vi.importActual on the aliased specifier).
//
// failReviewJob()'s own QUEUED/DEAD_LETTER/FAILED transition logic (given
// `retryable` + attempts-vs-maxAttempts) is unit-tested directly in
// lib/jobs/__tests__/review-jobs.test.ts. These tests instead assert that
// processReviewJob() classifies each failure correctly and calls
// failReviewJob(job, message, retryable) with the right `retryable` flag —
// which, combined with review-jobs.test.ts, proves the job ends up in the
// correct terminal/requeued state for each scenario below.
// ---------------------------------------------------------------------------

const {
  mockFindUnique,
  mockRunReview,
  mockBuildReviewInput,
  mockSelectProfile,
  mockPersistReviewResultAndCompleteJob,
  mockFailReviewJob,
  mockEnsureArtifactExtraction,
} = vi.hoisted(() => ({
  mockFindUnique: vi.fn(),
  mockRunReview: vi.fn(),
  mockBuildReviewInput: vi.fn(),
  mockSelectProfile: vi.fn(),
  mockPersistReviewResultAndCompleteJob: vi.fn(),
  mockFailReviewJob: vi.fn(),
  mockEnsureArtifactExtraction: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    submission: { findUnique: mockFindUnique },
  },
}));

// Phase 2 document extraction (lib/documents/ensure-artifact-extraction.ts)
// is mocked so these tests exercise processReviewJob()'s own per-artifact
// try/catch orchestration around it, not the real extraction/DB/storage
// logic (covered separately in lib/documents/__tests__).
vi.mock("@/lib/documents/ensure-artifact-extraction", () => ({
  ensureArtifactExtraction: mockEnsureArtifactExtraction,
}));

vi.mock("@/lib/ai/reviewer", async () => {
  const actual = await vi.importActual<typeof import("../../ai/reviewer")>("../../ai/reviewer");
  return {
    ...actual,
    runReview: mockRunReview,
    buildReviewInput: mockBuildReviewInput,
  };
});

vi.mock("@/lib/ai/review-profiles", () => ({
  selectProfile: mockSelectProfile,
  REVIEW_PROFILES_VERSION: "v1",
}));

vi.mock("@/lib/reviews/persist-review", () => ({
  persistReviewResultAndCompleteJob: mockPersistReviewResultAndCompleteJob,
}));

vi.mock("@/lib/jobs/review-jobs", () => ({
  failReviewJob: mockFailReviewJob,
}));

const { processReviewJob } = await import("../process-review-job");
const { ReviewParseError } = await import("@/lib/ai/reviewer");

const SUBMISSION_ROW = {
  id: "sub-1",
  workspaceId: "ws-1",
  title: "New deck",
  address: "123 Main St",
  jurisdiction: "Example County",
  permitType: "BUILDING" as const,
  projectType: "DECK_PATIO" as const,
  scopeOfWork: "Build a deck.",
  reviewContext: null,
  artifacts: [],
};

const RESULT = {
  verdict: "LIKELY_APPROVE" as const,
  summary: "Looks fine.",
  missingDocs: [],
  issues: [],
  rawPayload: { mock: true },
};

const PROFILE = { id: "generic" };
const INPUT = { title: "New deck" };

beforeEach(() => {
  mockFindUnique.mockReset();
  mockRunReview.mockReset();
  mockBuildReviewInput.mockReset();
  mockSelectProfile.mockReset();
  mockPersistReviewResultAndCompleteJob.mockReset();
  mockFailReviewJob.mockReset();
  mockEnsureArtifactExtraction.mockReset();

  mockFindUnique.mockResolvedValue(SUBMISSION_ROW);
  mockSelectProfile.mockReturnValue(PROFILE);
  mockBuildReviewInput.mockReturnValue(INPUT);
  mockRunReview.mockResolvedValue(RESULT);
  mockPersistReviewResultAndCompleteJob.mockResolvedValue(undefined);
  mockFailReviewJob.mockResolvedValue({});
  mockEnsureArtifactExtraction.mockResolvedValue(undefined);
});

describe("processReviewJob — success path", () => {
  it("loads the submission, runs the review, and atomically persists + completes the job", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "sub-1" } })
    );
    expect(mockSelectProfile).toHaveBeenCalledWith("BUILDING", "DECK_PATIO");
    expect(mockBuildReviewInput).toHaveBeenCalledWith(SUBMISSION_ROW, PROFILE);
    expect(mockRunReview).toHaveBeenCalledWith(INPUT);
    // persistReviewResultAndCompleteJob() now receives the full claimed job
    // (its ownership identity — id/lockedBy/attempts — is used for the
    // ownership-guarded SUCCEEDED transition; see persist-review.test.ts).
    // reviewProfileId/reviewProfileVersion come from the SAME `profile`
    // object selectProfile() returned above and buildReviewInput() was
    // called with — not re-derived here.
    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION_ROW,
        result: RESULT,
        reviewProfileId: "generic",
        reviewProfileVersion: "v1",
      },
      job
    );
    expect(mockFailReviewJob).not.toHaveBeenCalled();
  });
});

describe("processReviewJob — missing Submission → job ends FAILED", () => {
  it("fails the job as non-retryable and never calls runReview or the persistence layer", async () => {
    mockFindUnique.mockResolvedValue(null);
    const job = { id: "job-1", submissionId: "sub-missing", attempts: 1, maxAttempts: 3 };

    await processReviewJob(job as never);

    expect(mockRunReview).not.toHaveBeenCalled();
    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
    expect(mockFailReviewJob).toHaveBeenCalledWith(
      job,
      expect.stringContaining("sub-missing"),
      false
    );
  });
});

describe("processReviewJob — retryable failure, attempts remaining → job ends QUEUED", () => {
  it("classifies a rate-limit-shaped Anthropic error (429) as retryable", async () => {
    const rateLimitError = new APIError(429, {}, "Rate limited", new Headers());
    mockRunReview.mockRejectedValue(rateLimitError);
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3 };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, rateLimitError.message, true);
  });

  it("classifies a 'Review parsing failed:'-prefixed ReviewParseError as retryable", async () => {
    const parseError = new ReviewParseError("Review parsing failed: invalid JSON", {
      stopReason: "max_tokens",
      charLength: 10,
      outputTokens: 10,
      preview: "{",
      previewTruncated: false,
    });
    mockRunReview.mockRejectedValue(parseError);
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3 };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, parseError.message, true);
  });

  it("treats an exhausted persistence-layer error as retryable at the job level", async () => {
    const persistError = new Error("P2034 exhausted after 3 attempts");
    mockPersistReviewResultAndCompleteJob.mockRejectedValue(persistError);
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3 };

    await processReviewJob(job as never);

    expect(mockFailReviewJob).toHaveBeenCalledWith(job, persistError.message, true);
  });
});

describe("processReviewJob — retryable failure, attempts exhausted → job ends DEAD_LETTER", () => {
  it("still classifies the failure as retryable — failReviewJob's own attempts check dead-letters it", async () => {
    const rateLimitError = new APIError(429, {}, "Rate limited", new Headers());
    mockRunReview.mockRejectedValue(rateLimitError);
    const job = { id: "job-1", submissionId: "sub-1", attempts: 3, maxAttempts: 3 };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
    // processReviewJob always passes retryable=true here — it is
    // failReviewJob (attempts >= maxAttempts) that resolves this specific
    // job to DEAD_LETTER rather than QUEUED. See review-jobs.test.ts for
    // that transition's direct coverage.
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, rateLimitError.message, true);
  });
});

describe("processReviewJob — non-retryable failure → job ends FAILED", () => {
  it("classifies a missing Submission as non-retryable regardless of attempts remaining", async () => {
    mockFindUnique.mockResolvedValue(null);
    const job = { id: "job-1", submissionId: "sub-missing", attempts: 1, maxAttempts: 3 };

    await processReviewJob(job as never);

    expect(mockFailReviewJob).toHaveBeenCalledWith(job, expect.any(String), false);
  });
});

describe("processReviewJob — no Review row is ever persisted on any failure path", () => {
  it("never calls persistReviewResultAndCompleteJob when the submission is missing", async () => {
    mockFindUnique.mockResolvedValue(null);
    const job = { id: "job-1", submissionId: "sub-missing", attempts: 1, maxAttempts: 3 };
    await processReviewJob(job as never);
    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
  });

  it("never calls persistReviewResultAndCompleteJob when runReview throws", async () => {
    mockRunReview.mockRejectedValue(new Error("boom"));
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3 };
    await processReviewJob(job as never);
    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Phase 2 document extraction integration — ensureArtifactExtraction() is
// called once per submission artifact BEFORE buildReviewInput()/runReview(),
// and a per-artifact failure must never fail the whole ReviewJob nor affect
// the (still metadata-only) review input/evidence catalog. See
// lib/documents/__tests__ for the real extraction/caching logic itself.
// ---------------------------------------------------------------------------
describe("processReviewJob — Phase 2 document extraction integration", () => {
  const SUBMISSION_WITH_ARTIFACTS = {
    ...SUBMISSION_ROW,
    artifacts: [
      {
        id: "artifact-1",
        fileName: "site-plan.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1000,
        documentLabel: "Site plan",
        storagePath: "ws-1/sub-1/uuid-site-plan.pdf",
      },
      {
        id: "artifact-2",
        fileName: "notes.txt",
        mimeType: "text/plain",
        sizeBytes: 10,
        documentLabel: null,
        storagePath: "ws-1/sub-1/uuid-notes.txt",
      },
    ],
  };

  it("calls ensureArtifactExtraction once per artifact, before buildReviewInput/runReview", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);

    const callOrder: string[] = [];
    mockEnsureArtifactExtraction.mockImplementation(async (a: { id: string }) => {
      callOrder.push(`extract:${a.id}`);
    });
    mockBuildReviewInput.mockImplementation(() => {
      callOrder.push("buildReviewInput");
      return INPUT;
    });

    await processReviewJob(job as never);

    expect(mockEnsureArtifactExtraction).toHaveBeenCalledTimes(2);
    expect(mockEnsureArtifactExtraction).toHaveBeenNthCalledWith(
      1,
      SUBMISSION_WITH_ARTIFACTS.artifacts[0]
    );
    expect(mockEnsureArtifactExtraction).toHaveBeenNthCalledWith(
      2,
      SUBMISSION_WITH_ARTIFACTS.artifacts[1]
    );
    expect(callOrder).toEqual(["extract:artifact-1", "extract:artifact-2", "buildReviewInput"]);
    expect(mockFailReviewJob).not.toHaveBeenCalled();
  });

  it("continues processing remaining artifacts and completes the review normally when one artifact's extraction throws unexpectedly", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);

    mockEnsureArtifactExtraction.mockImplementation(async (a: { id: string }) => {
      if (a.id === "artifact-1") {
        throw new Error("storage download failed");
      }
    });

    const consoleErrorSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    await processReviewJob(job as never);

    expect(mockEnsureArtifactExtraction).toHaveBeenCalledTimes(2);
    expect(mockRunReview).toHaveBeenCalledWith(INPUT);
    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalled();
    expect(mockFailReviewJob).not.toHaveBeenCalled();

    // Only safe metadata (artifact ID) is logged — never the raw error.
    expect(consoleErrorSpy).toHaveBeenCalledTimes(1);
    const loggedArgs = consoleErrorSpy.mock.calls[0];
    expect(loggedArgs.join(" ")).toContain("artifact-1");
    expect(loggedArgs.join(" ")).not.toContain("storage download failed");

    consoleErrorSpy.mockRestore();
  });

  it("does not alter runReview's input — the evidence catalog remains metadata-only regardless of extraction outcome", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);
    mockEnsureArtifactExtraction.mockResolvedValue({ status: "SUCCEEDED" });

    await processReviewJob(job as never);

    // buildReviewInput() is called with exactly the same submissionForReview
    // shape as the no-extraction case — no extracted content, no new field.
    expect(mockBuildReviewInput).toHaveBeenCalledWith(
      {
        ...SUBMISSION_WITH_ARTIFACTS,
        artifacts: SUBMISSION_WITH_ARTIFACTS.artifacts.map((a) => ({
          artifactId: a.id,
          fileName: a.fileName,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          documentLabel: a.documentLabel,
        })),
      },
      PROFILE
    );
    expect(mockRunReview).toHaveBeenCalledWith(INPUT);
  });
});
