import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

// ---------------------------------------------------------------------------
// persistReviewResult()/persistReviewResultAndCompleteJob() both go through a
// shared internal core that calls db.$transaction() with a callback that, in
// turn, calls tx.review.count(), tx.review.create(), tx.submission.update()
// and (job-completion path only) tx.reviewJob.update(). We mock the "@/lib/db"
// module's `db` export so no real Prisma client / database is touched,
// following the same convention as lib/jobs/__tests__/review-jobs.test.ts.
// ---------------------------------------------------------------------------

const { mockTransaction, mockCount, mockReviewCreate, mockSubmissionUpdate, mockReviewJobUpdate } = vi.hoisted(() => ({
  mockTransaction: vi.fn(),
  mockCount: vi.fn(),
  mockReviewCreate: vi.fn(),
  mockSubmissionUpdate: vi.fn(),
  mockReviewJobUpdate: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $transaction: mockTransaction,
  },
}));

const { persistReviewResult, persistReviewResultAndCompleteJob } = await import("../persist-review");
import type { ReviewResult, ArtifactMeta } from "@/lib/ai/reviewer";

function makeTx() {
  return {
    review: { count: mockCount, create: mockReviewCreate },
    submission: { update: mockSubmissionUpdate },
    reviewJob: { update: mockReviewJobUpdate },
  };
}

beforeEach(() => {
  mockTransaction.mockReset();
  mockCount.mockReset();
  mockReviewCreate.mockReset();
  mockSubmissionUpdate.mockReset();
  mockReviewJobUpdate.mockReset();

  mockCount.mockResolvedValue(0);

  // $transaction invokes the callback with a tx client exposing the same
  // shape as `db`, matching how requestReview() previously used it directly.
  mockTransaction.mockImplementation(
    async (callback: (tx: unknown) => Promise<void>) => {
      await callback(makeTx());
    }
  );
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

function p2034(): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError("Transaction failed due to a write conflict", {
    code: "P2034",
    clientVersion: "test",
  });
}

describe("persistReviewResult — revision number", () => {
  it("computes revisionNumber as tx.review.count(...) + 1, scoped to the given submissionId, inside the transaction", async () => {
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

  it("uses SERIALIZABLE isolation for the transaction", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith(),
    });

    expect(mockTransaction).toHaveBeenCalledWith(
      expect.any(Function),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );
  });

  it("calls tx.review.count() before tx.review.create(), inside the same transaction callback", async () => {
    const callOrder: string[] = [];
    mockCount.mockImplementation(async () => {
      callOrder.push("count");
      return 0;
    });
    mockReviewCreate.mockImplementation(async () => {
      callOrder.push("create");
    });

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith(),
    });

    expect(callOrder).toEqual(["count", "create"]);
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });
});

describe("persistReviewResult — Review snapshot + provenance fields", () => {
  it("creates a Review with the snapshot fields taken from the submission and provenance from the result", async () => {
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

  it("does not touch reviewJob when using persistReviewResult (non-job path)", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith(),
    });

    expect(mockReviewJobUpdate).not.toHaveBeenCalled();
  });
});

describe("persistReviewResultAndCompleteJob — atomic job completion", () => {
  it("marks the ReviewJob SUCCEEDED inside the same transaction as the Review/Submission writes", async () => {
    const callOrder: string[] = [];
    mockReviewCreate.mockImplementation(async () => {
      callOrder.push("review.create");
    });
    mockSubmissionUpdate.mockImplementation(async () => {
      callOrder.push("submission.update");
    });
    mockReviewJobUpdate.mockImplementation(async () => {
      callOrder.push("reviewJob.update");
    });

    await persistReviewResultAndCompleteJob(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        result: resultWith(),
      },
      "job-1"
    );

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(["review.create", "submission.update", "reviewJob.update"]);
    expect(mockReviewJobUpdate).toHaveBeenCalledWith({
      where: { id: "job-1" },
      data: {
        status: "SUCCEEDED",
        completedAt: expect.any(Date),
        lockedAt: null,
        lockedBy: null,
        lastError: null,
      },
    });
  });
});

describe("SERIALIZABLE conflict retry (P2034)", () => {
  it("retries the transaction on a P2034 error and succeeds on the second attempt", async () => {
    let call = 0;
    mockTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<void>) => {
      call++;
      if (call === 1) throw p2034();
      await callback(makeTx());
    });

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      result: resultWith(),
    });

    expect(mockTransaction).toHaveBeenCalledTimes(2);
    expect(mockReviewCreate).toHaveBeenCalledTimes(1);
  });

  it("rethrows after 3 total attempts all failing with P2034", async () => {
    mockTransaction.mockImplementation(async () => {
      throw p2034();
    });

    await expect(
      persistReviewResult({
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        result: resultWith(),
      })
    ).rejects.toMatchObject({ code: "P2034" });

    expect(mockTransaction).toHaveBeenCalledTimes(3);
  });

  it("does not retry a non-P2034 error — propagates immediately on first occurrence", async () => {
    const otherError = new Error("some other database error");
    mockTransaction.mockImplementation(async () => {
      throw otherError;
    });

    await expect(
      persistReviewResult({
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        result: resultWith(),
      })
    ).rejects.toBe(otherError);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });
});
