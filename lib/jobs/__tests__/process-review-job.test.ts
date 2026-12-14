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
  mockBeingDeleted,
} = vi.hoisted(() => ({
  mockBeingDeleted: vi.fn(),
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

vi.mock("@/lib/account-deletion/state", () => ({
  workspaceBeingDeleted: mockBeingDeleted,
}));

const { processReviewJob } = await import("../process-review-job");
const { ReviewParseError } = await import("@/lib/ai/reviewer");

const SUBMISSION_ROW = {
  id: "sub-1",
  workspaceId: "ws-1",
  title: "New deck",
  address: "123 Main St",
  jurisdiction: "Example County",
  // Trusted-resolver fields (lib/geo/) — Commit 2 (multi-pack composition).
  // Default UNRESOLVED/null here so selectRulePacks()'s LOCAL branch never
  // matches unless a test explicitly overrides these.
  resolvedJurisdictionId: null as string | null,
  resolutionStatus: "UNRESOLVED" as const,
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
  mockBeingDeleted.mockReset();
  mockBeingDeleted.mockResolvedValue(false);
});

describe("processReviewJob — account deletion", () => {
  const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

  it("checks the workspace right before calling Anthropic", async () => {
    await processReviewJob(job as never);
    expect(mockBeingDeleted).toHaveBeenCalledWith("ws-1");
    expect(mockBeingDeleted.mock.invocationCallOrder[0]).toBeLessThan(mockRunReview.mock.invocationCallOrder[0]);
    expect(mockEnsureArtifactExtraction.mock.invocationCallOrder.every((o) => o < mockBeingDeleted.mock.invocationCallOrder[0])).toBe(true);
  });

  it("sends nothing and fails the job for good when the workspace is being deleted", async () => {
    mockBeingDeleted.mockResolvedValue(true);
    await processReviewJob(job as never);
    expect(mockRunReview).not.toHaveBeenCalled();
    expect(mockPersistReviewResultAndCompleteJob).not.toHaveBeenCalled();
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, "Workspace is being deleted", false);
  });

  it("sends nothing, and retries later, when the check itself fails", async () => {
    mockBeingDeleted.mockRejectedValue(new Error("connection lost"));
    await processReviewJob(job as never);
    expect(mockRunReview).not.toHaveBeenCalled();
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, "connection lost", true);
  });
});

describe("processReviewJob — transient Anthropic failures with SDK retries off", () => {
  const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

  // Each of these used to be retried inside the SDK. Now the job retries them.
  it.each([
    ["overloaded (529)", 529],
    ["server error (500)", 500],
    ["rate limited (429)", 429],
    ["request timeout (408)", 408],
    ["conflict (409)", 409],
  ])("requeues the job after %s", async (_label, status) => {
    mockRunReview.mockRejectedValue(new APIError(status, { type: "error" }, "transient", new Headers()));
    await processReviewJob(job as never);
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, expect.any(String), true);
  });

  it("requeues the job after a connection failure", async () => {
    const { APIConnectionError } = await import("@anthropic-ai/sdk");
    mockRunReview.mockRejectedValue(new APIConnectionError({ message: "socket hang up" }));
    await processReviewJob(job as never);
    expect(mockFailReviewJob).toHaveBeenCalledWith(job, expect.any(String), true);
  });
});

describe("processReviewJob — success path", () => {
  it("loads the submission, runs the review, and atomically persists + completes the job", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockFindUnique).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "sub-1" } })
    );
    expect(mockSelectProfile).toHaveBeenCalledWith("BUILDING", "DECK_PATIO");
    expect(mockBuildReviewInput).toHaveBeenCalledWith(SUBMISSION_ROW, PROFILE, []);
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
        // SUBMISSION_ROW.jurisdiction is "Example County" — not California
        // — so selectRulePacks() (real, unmocked module) resolves to an
        // empty applied-pack set.
        appliedRulePacks: [],
      },
      job
    );
    expect(mockFailReviewJob).not.toHaveBeenCalled();
  });
});

describe("processReviewJob — multi-pack rule-pack provenance (Commit 2)", () => {
  it("passes the real applicable STATE pack as the sole appliedRulePacks entry when jurisdiction is California and the profile matches the pilot pack", async () => {
    mockFindUnique.mockResolvedValue({ ...SUBMISSION_ROW, jurisdiction: "Testville, CA" });
    mockSelectProfile.mockReturnValue({ id: "building-adu" });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      expect.objectContaining({
        appliedRulePacks: [
          {
            pack: expect.objectContaining({ id: "california-building-adu", version: "v1" }),
            layer: "STATE",
            position: 0,
            jurisdictionId: null,
          },
        ],
      }),
      job
    );
    // Same computed value threaded into buildReviewInput()'s composed
    // jurisdictionRules — never independently recomputed for provenance.
    expect(mockBuildReviewInput).toHaveBeenCalledWith(
      expect.objectContaining({ jurisdiction: "Testville, CA" }),
      { id: "building-adu" },
      expect.arrayContaining([expect.objectContaining({ id: "rule:california:building-adu:setback" })])
    );
  });

  it("passes an empty appliedRulePacks array when jurisdiction is California but the profile has no applicable pack", async () => {
    mockFindUnique.mockResolvedValue({ ...SUBMISSION_ROW, jurisdiction: "Testville, CA" });
    mockSelectProfile.mockReturnValue({ id: "generic" });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      expect.objectContaining({ appliedRulePacks: [] }),
      job
    );
  });

  it("passes an empty appliedRulePacks array when the profile matches the pilot pack but jurisdiction is not California", async () => {
    mockFindUnique.mockResolvedValue({ ...SUBMISSION_ROW, jurisdiction: "Example County" });
    mockSelectProfile.mockReturnValue({ id: "building-adu" });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      expect.objectContaining({ appliedRulePacks: [] }),
      job
    );
  });

  it("passes an empty appliedRulePacks array when resolutionStatus is USER_CONFIRMED but the coastal-zone fact is absent (real Los Angeles County LOCAL pack still fails closed to UNKNOWN)", async () => {
    mockFindUnique.mockResolvedValue({
      ...SUBMISSION_ROW,
      jurisdiction: "Example County",
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "USER_CONFIRMED",
    });
    mockSelectProfile.mockReturnValue({ id: "building-adu" });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      expect.objectContaining({ appliedRulePacks: [] }),
      job
    );
  });

  it("reads a persisted coastal-zone INSIDE fact without error and still yields an empty appliedRulePacks array (real Los Angeles County LOCAL pack requires OUTSIDE — Marina del Rey is excluded by this gate)", async () => {
    mockFindUnique.mockResolvedValue({
      ...SUBMISSION_ROW,
      jurisdiction: "Example County",
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "USER_CONFIRMED",
      applicabilityFacts: [{ factKey: "coastal-zone", factValue: "INSIDE", source: "government-gis" }],
    });
    mockSelectProfile.mockReturnValue({ id: "building-adu" });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      expect.objectContaining({ appliedRulePacks: [] }),
      job
    );
    expect(mockFailReviewJob).not.toHaveBeenCalled();
  });

  it("passes both the real STATE pack (position 0) and the real Los Angeles County LOCAL pack (position 1) when USER_CONFIRMED + coastal-zone OUTSIDE + building-adu — East Los Angeles is the real non-Coastal proof path", async () => {
    mockFindUnique.mockResolvedValue({
      ...SUBMISSION_ROW,
      // California jurisdiction string so the (unrelated, free-text-keyed)
      // STATE branch also applies here — proving STATE+LOCAL composition
      // together, not merely the LOCAL branch in isolation.
      jurisdiction: "Testville, CA",
      resolvedJurisdictionId: "us-ca-los-angeles-county",
      resolutionStatus: "USER_CONFIRMED",
      applicabilityFacts: [{ factKey: "coastal-zone", factValue: "OUTSIDE", source: "government-gis" }],
    });
    mockSelectProfile.mockReturnValue({ id: "building-adu" });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalledWith(
      expect.objectContaining({
        appliedRulePacks: [
          {
            pack: expect.objectContaining({ id: "california-building-adu", version: "v1" }),
            layer: "STATE",
            position: 0,
            jurisdictionId: null,
          },
          {
            pack: expect.objectContaining({ id: "los-angeles-county-building-adu", version: "v1" }),
            layer: "LOCAL",
            position: 1,
            jurisdictionId: "us-ca-los-angeles-county",
          },
        ],
      }),
      job
    );
    expect(mockBuildReviewInput).toHaveBeenCalledWith(
      expect.anything(),
      { id: "building-adu" },
      expect.arrayContaining([
        expect.objectContaining({ id: "rule:california:building-adu:los-angeles-county-rental-duration" }),
      ])
    );
    expect(mockFailReviewJob).not.toHaveBeenCalled();
  });

  it("reads a submission with no applicabilityFacts rows without error (Prisma returns an empty array, not undefined, for an empty relation)", async () => {
    mockFindUnique.mockResolvedValue({ ...SUBMISSION_ROW, applicabilityFacts: [] });
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };

    await processReviewJob(job as never);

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

  it("a SUCCEEDED row with no persisted pages contributes no extractedPages (structurally incomplete — treated as no extraction)", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);
    mockEnsureArtifactExtraction.mockResolvedValue({ status: "SUCCEEDED" });

    await processReviewJob(job as never);

    // buildReviewInput() is called with exactly the same submissionForReview
    // shape as the no-extraction case — no extracted content threaded
    // through, since the mocked row has no `pages` at all.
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
      PROFILE,
      []
    );
    expect(mockRunReview).toHaveBeenCalledWith(INPUT);
  });

  it("Commit 2: threads a successful cached extraction's pages onto that artifact's ArtifactMeta.extractedPages", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);

    const SUCCEEDED_PAGES = [{ pageNumber: 1, chunks: [{ index: 0, text: "Extracted text." }] }];
    mockEnsureArtifactExtraction.mockImplementation(async (a: { id: string }) => {
      if (a.id === "artifact-1") {
        return { status: "SUCCEEDED", pages: SUCCEEDED_PAGES };
      }
      // artifact-2 (notes.txt) is a non-PDF — UNAVAILABLE, no pages.
      return { status: "UNAVAILABLE", pages: null };
    });

    await processReviewJob(job as never);

    expect(mockBuildReviewInput).toHaveBeenCalledWith(
      {
        ...SUBMISSION_WITH_ARTIFACTS,
        artifacts: [
          {
            artifactId: "artifact-1",
            fileName: "site-plan.pdf",
            mimeType: "application/pdf",
            sizeBytes: 1000,
            documentLabel: "Site plan",
            extractedPages: SUCCEEDED_PAGES,
          },
          {
            artifactId: "artifact-2",
            fileName: "notes.txt",
            mimeType: "text/plain",
            sizeBytes: 10,
            documentLabel: null,
            extractedPages: undefined,
          },
        ],
      },
      PROFILE,
      []
    );
  });

  it("Commit 2: an UNAVAILABLE extraction contributes zero extractedPages for that artifact, but the artifact is still present (ARTIFACT metadata evidence unaffected)", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);
    mockEnsureArtifactExtraction.mockResolvedValue({
      status: "UNAVAILABLE",
      pages: null,
      unavailableReason: "NO_TEXT_LAYER",
    });

    await processReviewJob(job as never);

    const call = mockBuildReviewInput.mock.calls[0][0];
    expect(call.artifacts).toHaveLength(2);
    for (const artifact of call.artifacts) {
      expect(artifact.extractedPages).toBeUndefined();
    }
  });

  it("Commit 2: extraction failure (unexpected throw) still doesn't fail the whole ReviewJob and contributes no extractedPages (regression on Commit 1 behavior)", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_WITH_ARTIFACTS);
    mockEnsureArtifactExtraction.mockRejectedValue(new Error("storage download failed"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    await processReviewJob(job as never);

    expect(mockFailReviewJob).not.toHaveBeenCalled();
    expect(mockPersistReviewResultAndCompleteJob).toHaveBeenCalled();
    const call = mockBuildReviewInput.mock.calls[0][0];
    for (const artifact of call.artifacts) {
      expect(artifact.extractedPages).toBeUndefined();
    }

    vi.restoreAllMocks();
  });

  it("Commit 2: metadata-only review behavior (no artifacts at all) remains fully valid", async () => {
    const job = { id: "job-1", submissionId: "sub-1", attempts: 1, maxAttempts: 3, lockedBy: "worker-1" };
    mockFindUnique.mockResolvedValue(SUBMISSION_ROW); // artifacts: []

    await processReviewJob(job as never);

    expect(mockEnsureArtifactExtraction).not.toHaveBeenCalled();
    expect(mockBuildReviewInput).toHaveBeenCalledWith(SUBMISSION_ROW, PROFILE, []);
    expect(mockFailReviewJob).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// extractedPagesFromRow() — structural validator for a cached
// ArtifactExtraction row's persisted `pages` Json column. Exported for
// testability only (production code only reaches it via processReviewJob()
// above).
// ---------------------------------------------------------------------------
describe("extractedPagesFromRow", () => {
  it("returns the pages array unchanged for a structurally valid SUCCEEDED row", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    const pages = [{ pageNumber: 1, chunks: [{ index: 0, text: "hello" }] }];
    expect(extractedPagesFromRow({ status: "SUCCEEDED", pages } as never)).toEqual(pages);
  });

  it("returns undefined for a non-SUCCEEDED (UNAVAILABLE) row", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    expect(
      extractedPagesFromRow({
        status: "UNAVAILABLE",
        pages: [{ pageNumber: 1, chunks: [] }],
      } as never)
    ).toBeUndefined();
  });

  it("returns undefined when pages is null", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    expect(extractedPagesFromRow({ status: "SUCCEEDED", pages: null } as never)).toBeUndefined();
  });

  it("returns undefined when pages is not an array", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    expect(extractedPagesFromRow({ status: "SUCCEEDED", pages: { not: "an array" } } as never)).toBeUndefined();
  });

  it("returns undefined when a page is missing pageNumber or chunks", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    expect(
      extractedPagesFromRow({ status: "SUCCEEDED", pages: [{ chunks: [] }] } as never)
    ).toBeUndefined();
  });

  it("returns undefined when a chunk is missing index or text", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    expect(
      extractedPagesFromRow({
        status: "SUCCEEDED",
        pages: [{ pageNumber: 1, chunks: [{ index: 0 }] }],
      } as never)
    ).toBeUndefined();
  });

  it("returns undefined for a null/undefined row", async () => {
    const { extractedPagesFromRow } = await import("../process-review-job");
    expect(extractedPagesFromRow(null)).toBeUndefined();
    expect(extractedPagesFromRow(undefined)).toBeUndefined();
  });
});
