import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// persistReviewResult() calls db.review.count(), db.$transaction(), and
// (inside the transaction callback) tx.review.create() / tx.submission.update().
// We mock the "@/lib/db" module's `db` export so no real Prisma client /
// database is touched, following the same convention as
// lib/jobs/__tests__/review-jobs.test.ts.
// ---------------------------------------------------------------------------

const { mockCount, mockTransaction, mockReviewCreate, mockSubmissionUpdate } = vi.hoisted(() => ({
  mockCount: vi.fn(),
  mockTransaction: vi.fn(),
  mockReviewCreate: vi.fn(),
  mockSubmissionUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    review: { count: mockCount },
    $transaction: mockTransaction,
  },
}));

const { persistReviewResult } = await import("../persist-review");
import type { ReviewResult, ArtifactMeta } from "@/lib/ai/reviewer";

beforeEach(() => {
  mockCount.mockReset();
  mockTransaction.mockReset();
  mockReviewCreate.mockReset();
  mockSubmissionUpdate.mockReset();

  // $transaction invokes the callback with a tx client exposing the same
  // shape as `db`, matching how requestReview() previously used it directly.
  mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
    await callback({
      review: { create: mockReviewCreate },
      submission: { update: mockSubmissionUpdate },
    });
  });
});

const ARTIFACTS: ArtifactMeta[] = [
  { fileName: "site-plan.pdf", mimeType: "application/pdf", sizeBytes: 250_000, documentLabel: "Site plan" },
];

const SUBMISSION = {
  title: "New single-family home",
  scopeOfWork: "Construct a new single-family residence.",
  jurisdiction: "Example County",
  permitType: "BUILDING" as const,
  projectType: "NEW_CONSTRUCTION" as const,
  reviewContext: "No HOA restrictions.",
  artifacts: ARTIFACTS,
};

function resultWith(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    verdict: "LIKELY_APPROVE",
    summary: "Looks fine.",
    missingDocs: [],
    issues: [],
    rawPayload: { mock: true },
    ...overrides,
  };
}

describe("persistReviewResult — revision number", () => {
  it("computes revisionNumber as db.review.count(...) + 1, scoped to the given submissionId", async () => {
    mockCount.mockResolvedValue(2);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith(),
    });

    expect(mockCount).toHaveBeenCalledWith({ where: { submissionId: "sub-1" } });
    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ revisionNumber: 3 }),
      })
    );
  });

  it("calls db.review.count() before db.$transaction()", async () => {
    mockCount.mockResolvedValue(0);
    const callOrder: string[] = [];
    mockCount.mockImplementation(async () => {
      callOrder.push("count");
      return 0;
    });
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      callOrder.push("transaction");
      await callback({ review: { create: mockReviewCreate }, submission: { update: mockSubmissionUpdate } });
    });

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith(),
    });

    expect(callOrder).toEqual(["count", "transaction"]);
  });
});

describe("persistReviewResult — Review snapshot + provenance fields", () => {
  it("creates a Review with the snapshot fields taken from the submission and provenance from the result", async () => {
    mockCount.mockResolvedValue(0);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith({ summary: "All good.", missingDocs: ["Elevation drawings"] }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        workspaceId: "ws-1",
        submissionId: "sub-1",
        snapshotTitle: SUBMISSION.title,
        snapshotScopeOfWork: SUBMISSION.scopeOfWork,
        snapshotJurisdiction: SUBMISSION.jurisdiction,
        snapshotPermitType: SUBMISSION.permitType,
        snapshotProjectType: SUBMISSION.projectType,
        snapshotReviewContext: SUBMISSION.reviewContext,
        snapshotArtifacts: [
          JSON.stringify({
            fileName: "site-plan.pdf",
            mimeType: "application/pdf",
            sizeBytes: 250_000,
            documentLabel: "Site plan",
          }),
        ],
        verdict: "LIKELY_APPROVE",
        summary: "All good.",
        missingDocs: ["Elevation drawings"],
      }),
    });
  });

  it("creates nested ReviewIssues matching the result's issues", async () => {
    mockCount.mockResolvedValue(0);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith({
        issues: [
          { severity: "MAJOR", category: "Egress", description: "Missing egress window.", codeReference: "IRC R310.1" },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              { severity: "MAJOR", category: "Egress", description: "Missing egress window.", codeReference: "IRC R310.1" },
            ],
          },
        }),
      })
    );
  });

  it("defaults a null documentLabel to null in the serialized snapshotArtifacts entry", async () => {
    mockCount.mockResolvedValue(0);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: {
        ...SUBMISSION,
        artifacts: [{ fileName: "unlabeled.pdf", mimeType: "application/pdf", sizeBytes: 1000, documentLabel: null }],
      },
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          snapshotArtifacts: [
            JSON.stringify({ fileName: "unlabeled.pdf", mimeType: "application/pdf", sizeBytes: 1000, documentLabel: null }),
          ],
        }),
      })
    );
  });
});

describe("persistReviewResult — status derivation", () => {
  it("sets the submission status to NEEDS_REVISION when any issue is CRITICAL", async () => {
    mockCount.mockResolvedValue(0);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith({
        issues: [
          { severity: "CRITICAL", category: "Setback", description: "Setback violation.", codeReference: null },
        ],
      }),
    });

    expect(mockSubmissionUpdate).toHaveBeenCalledWith({
      where: { id: "sub-1" },
      data: { status: "NEEDS_REVISION" },
    });
  });

  it("sets the submission status to REVIEWED when no issue is CRITICAL", async () => {
    mockCount.mockResolvedValue(0);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith({
        issues: [
          { severity: "MAJOR", category: "Structural", description: "Missing calcs.", codeReference: null },
        ],
      }),
    });

    expect(mockSubmissionUpdate).toHaveBeenCalledWith({
      where: { id: "sub-1" },
      data: { status: "REVIEWED" },
    });
  });

  it("sets the submission status to REVIEWED when there are no issues at all", async () => {
    mockCount.mockResolvedValue(0);

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith({ issues: [] }),
    });

    expect(mockSubmissionUpdate).toHaveBeenCalledWith({
      where: { id: "sub-1" },
      data: { status: "REVIEWED" },
    });
  });
});
