import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Prisma } from "@prisma/client";

// ---------------------------------------------------------------------------
// persistReviewResult()/persistReviewResultAndCompleteJob() both go through a
// shared internal core that calls db.$transaction() with a callback that, in
// turn, calls tx.review.count(), tx.review.create(), tx.submission.update()
// and (job-completion path only) tx.reviewJob.update(). We mock the "@/lib/db"
// module's `db` export so no real Prisma client / database is touched,
// following the same convention as lib/jobs/__tests__/review-jobs.test.ts.
// ---------------------------------------------------------------------------

const { mockTransaction, mockCount, mockReviewCreate, mockSubmissionUpdate, mockReviewJobUpdateMany } = vi.hoisted(() => ({
  mockTransaction: vi.fn(),
  mockCount: vi.fn(),
  mockReviewCreate: vi.fn(),
  mockSubmissionUpdate: vi.fn(),
  mockReviewJobUpdateMany: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  db: {
    $transaction: mockTransaction,
  },
}));

const { persistReviewResult, persistReviewResultAndCompleteJob, ReviewJobOwnershipLostError } = await import(
  "../persist-review"
);
import type { ReviewResult, ArtifactMeta } from "@/lib/ai/reviewer";
import type { AppliedRulePack } from "../../rules/types";
import { CALIFORNIA_BUILDING_ADU_PACK } from "../../rules/california-building-adu";
import { FIXTURE_LOCAL_RULE_PACK } from "../../rules/__tests__/fixtures";

// Reused across the multi-pack provenance describe block below — mirrors
// exactly what select-pack.ts's selectRulePacks() would produce for a
// California STATE-only review, and (injected fixture only, never
// production-reachable) a STATE+LOCAL composition.
const STATE_APPLIED: AppliedRulePack = {
  pack: CALIFORNIA_BUILDING_ADU_PACK,
  layer: "STATE",
  position: 0,
  jurisdictionId: null,
};

const LOCAL_APPLIED: AppliedRulePack = {
  pack: FIXTURE_LOCAL_RULE_PACK,
  layer: "LOCAL",
  position: 1,
  jurisdictionId: "us-ca-los-angeles-county",
};

function makeTx() {
  return {
    review: { count: mockCount, create: mockReviewCreate },
    submission: { update: mockSubmissionUpdate },
    reviewJob: { updateMany: mockReviewJobUpdateMany },
  };
}

beforeEach(() => {
  mockTransaction.mockReset();
  mockCount.mockReset();
  mockReviewCreate.mockReset();
  mockSubmissionUpdate.mockReset();
  mockReviewJobUpdateMany.mockReset();

  mockCount.mockResolvedValue(0);
  // Default: ownership guard always matches one row unless a test overrides
  // this to simulate a superseded/lost-ownership attempt (count: 0).
  mockReviewJobUpdateMany.mockResolvedValue({ count: 1 });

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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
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
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
      }),
    });
  });

  it("creates nested ReviewIssues matching the result's issues", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Egress",
            description: "Missing egress window.",
            codeReference: "IRC R310.1",
            evidenceRefs: ["scope:scopeOfWork"],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              {
                severity: "MAJOR",
                category: "Egress",
                description: "Missing egress window.",
                codeReference: "IRC R310.1",
                evidence: [],
                remediationActionType: null,
                remediationAction: null,
                remediationTarget: null,
              },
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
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

describe("persistReviewResult — evidence persistence", () => {
  const EVIDENCE_A = { id: "scope:scopeOfWork", type: "SCOPE_FACT" as const, label: "Scope of work", value: "Construct a new single-family residence." };
  const EVIDENCE_B = { id: "artifact:artifact-1", type: "ARTIFACT" as const, label: "site-plan.pdf", value: "Site plan" };

  it("persists an issue's resolved evidence exactly as provided, matching the catalog entries it was resolved from", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Egress",
            description: "Missing egress window.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
            evidence: [EVIDENCE_A],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({ evidence: [EVIDENCE_A] }),
            ],
          },
        }),
      })
    );
  });

  it("persists multiple evidence items for an issue with multiple refs, in the given order", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Egress",
            description: "Missing egress window.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork", "artifact:artifact-1"],
            evidence: [EVIDENCE_A, EVIDENCE_B],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [expect.objectContaining({ evidence: [EVIDENCE_A, EVIDENCE_B] })],
          },
        }),
      })
    );
  });

  it("defaults evidence to an empty array when an issue has no evidence field (e.g. a MOCK_REVIEWER-shaped result)", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MINOR",
            category: "Energy Compliance",
            description: "Title 24 forms not referenced.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
            // no `evidence` field — matches MOCK_RESULT's shape
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: { create: [expect.objectContaining({ evidence: [] })] },
        }),
      })
    );
  });

  it("persists only resolved catalog fields on evidence — no evidenceRefs or other issue-level fields leak into the DB write", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Egress",
            description: "Missing egress window.",
            codeReference: "IRC R310.1",
            evidenceRefs: ["scope:scopeOfWork"],
            evidence: [EVIDENCE_A],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              {
                severity: "MAJOR",
                category: "Egress",
                description: "Missing egress window.",
                codeReference: "IRC R310.1",
                evidence: [EVIDENCE_A],
                remediationActionType: null,
                remediationAction: null,
                remediationTarget: null,
              },
            ],
          },
        }),
      })
    );
  });

  it("persists a DOCX-sourced (chunk-only-id) DOCUMENT_EXCERPT resolved evidence item through the exact same unchanged code path as PDF (Commit 2 regression — no DOCX special-casing needed)", async () => {
    const DOCX_EVIDENCE = {
      id: "excerpt:docxabc:c0",
      type: "DOCUMENT_EXCERPT" as const,
      label: "Project narrative · Excerpt 1",
      value: "This project adds a rear addition.",
    };

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MINOR",
            category: "Scope",
            description: "Narrative describes a rear addition not reflected elsewhere.",
            codeReference: null,
            evidenceRefs: ["excerpt:docxabc:c0"],
            evidence: [DOCX_EVIDENCE],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: { create: [expect.objectContaining({ evidence: [DOCX_EVIDENCE] })] },
        }),
      })
    );
  });

  it("persistReviewResultAndCompleteJob (worker path) persists evidence identically to persistReviewResult, via the same shared core", async () => {
    await persistReviewResultAndCompleteJob(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        result: resultWith({
          issues: [
            {
              severity: "MAJOR",
              category: "Egress",
              description: "Missing egress window.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork"],
              evidence: [EVIDENCE_A],
            },
          ],
        }),
      },
      CLAIMED_JOB
    );

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: { create: [expect.objectContaining({ evidence: [EVIDENCE_A] })] },
        }),
      })
    );
  });
});

describe("persistReviewResult — remediation persistence (Commit 1 of the remediation milestone)", () => {
  it("maps a valid remediation's three fields to the three parallel nullable columns", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Documentation",
            description: "Site plan is missing.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
            remediation: {
              actionType: "UPLOAD_DOCUMENT",
              action: "Submit a dimensioned site plan showing property lines and setbacks.",
              target: "Dimensioned site plan showing property lines, setbacks, and both structures",
            },
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({
                remediationActionType: "UPLOAD_DOCUMENT",
                remediationAction: "Submit a dimensioned site plan showing property lines and setbacks.",
                remediationTarget:
                  "Dimensioned site plan showing property lines, setbacks, and both structures",
              }),
            ],
          },
        }),
      })
    );
  });

  it("persists a valid remediation with no target as remediationTarget: null", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Setback",
            description: "Local requirement conflicts with the state maximum.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
            remediation: {
              actionType: "RESOLVE_WITH_AHJ",
              action: "Confirm the applicable setback with the AHJ.",
            },
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({
                remediationActionType: "RESOLVE_WITH_AHJ",
                remediationAction: "Confirm the applicable setback with the AHJ.",
                remediationTarget: null,
              }),
            ],
          },
        }),
      })
    );
  });

  it("persists remediation: null as all three columns null", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MINOR",
            category: "Energy Compliance",
            description: "Title 24 forms not referenced.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
            remediation: null,
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({
                remediationActionType: null,
                remediationAction: null,
                remediationTarget: null,
              }),
            ],
          },
        }),
      })
    );
  });

  it("defaults to all three columns null when an issue has no remediation field at all (e.g. a MOCK_REVIEWER-shaped result)", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MINOR",
            category: "Energy Compliance",
            description: "Title 24 forms not referenced.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
            // no `remediation` field — matches MOCK_RESULT's shape
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({
                remediationActionType: null,
                remediationAction: null,
                remediationTarget: null,
              }),
            ],
          },
        }),
      })
    );
  });

  it("persists remediation identically via persistReviewResultAndCompleteJob (worker path), through the same shared core", async () => {
    await persistReviewResultAndCompleteJob(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        result: resultWith({
          issues: [
            {
              severity: "MAJOR",
              category: "Documentation",
              description: "Site plan is missing.",
              codeReference: null,
              evidenceRefs: ["scope:scopeOfWork"],
              remediation: {
                actionType: "UPLOAD_DOCUMENT",
                action: "Submit a dimensioned site plan.",
                target: "Dimensioned site plan",
              },
            },
          ],
        }),
      },
      CLAIMED_JOB
    );

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({
                remediationActionType: "UPLOAD_DOCUMENT",
                remediationAction: "Submit a dimensioned site plan.",
                remediationTarget: "Dimensioned site plan",
              }),
            ],
          },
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "CRITICAL",
            category: "Setback",
            description: "Setback violation.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
          },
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Structural",
            description: "Missing calcs.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
          },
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith(),
    });

    expect(mockReviewJobUpdateMany).not.toHaveBeenCalled();
  });
});

describe("persistReviewResult / persistReviewResultAndCompleteJob — multi-pack rule-pack provenance (Commit 2)", () => {
  it("persists the legacy rulePackId/rulePackVersion mirror AND a single STATE ReviewRulePack child row for a STATE-only appliedRulePacks", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [STATE_APPLIED],
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rulePackId: "california-building-adu",
          rulePackVersion: "v1",
          rulePacks: {
            create: [
              { rulePackId: "california-building-adu", rulePackVersion: "v1", layer: "STATE", position: 0, jurisdictionId: null },
            ],
          },
        }),
      })
    );
  });

  it("persists null/null legacy fields and zero ReviewRulePack rows when appliedRulePacks is []", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [],
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rulePackId: null,
          rulePackVersion: null,
          rulePacks: { create: [] },
        }),
      })
    );
  });

  it("defaults to null/null legacy fields and zero ReviewRulePack rows when the caller omits appliedRulePacks entirely (historical/pre-wiring call shape)", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ rulePackId: null, rulePackVersion: null, rulePacks: { create: [] } }),
      })
    );
  });

  it("persists rule-pack provenance identically via persistReviewResultAndCompleteJob (worker path), through the same shared core", async () => {
    await persistReviewResultAndCompleteJob(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        appliedRulePacks: [STATE_APPLIED],
        result: resultWith(),
      },
      CLAIMED_JOB
    );

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rulePackId: "california-building-adu",
          rulePackVersion: "v1",
          rulePacks: {
            create: [
              { rulePackId: "california-building-adu", rulePackVersion: "v1", layer: "STATE", position: 0, jurisdictionId: null },
            ],
          },
        }),
      })
    );
  });

  it("persists a STATE + LOCAL appliedRulePacks set as two ReviewRulePack child rows, in position order, with the legacy mirror carrying ONLY the STATE pack", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [STATE_APPLIED, LOCAL_APPLIED],
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rulePackId: "california-building-adu",
          rulePackVersion: "v1",
          rulePacks: {
            create: [
              { rulePackId: "california-building-adu", rulePackVersion: "v1", layer: "STATE", position: 0, jurisdictionId: null },
              {
                rulePackId: FIXTURE_LOCAL_RULE_PACK.id,
                rulePackVersion: FIXTURE_LOCAL_RULE_PACK.version,
                layer: "LOCAL",
                position: 1,
                jurisdictionId: "us-ca-los-angeles-county",
              },
            ],
          },
        }),
      })
    );
  });

  it("legacy fields remain null for a LOCAL-only appliedRulePacks set (no STATE pack applies) — LOCAL provenance is never stuffed into the legacy singular fields", async () => {
    const localOnly: AppliedRulePack = { ...LOCAL_APPLIED, position: 0 };
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [localOnly],
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          rulePackId: null,
          rulePackVersion: null,
          rulePacks: {
            create: [
              {
                rulePackId: FIXTURE_LOCAL_RULE_PACK.id,
                rulePackVersion: FIXTURE_LOCAL_RULE_PACK.version,
                layer: "LOCAL",
                position: 0,
                jurisdictionId: "us-ca-los-angeles-county",
              },
            ],
          },
        }),
      })
    );
  });

  it("throws before ever calling tx.review.create() when appliedRulePacks has a duplicate rulePackId (constraint-safe construction)", async () => {
    await expect(
      persistReviewResult({
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        appliedRulePacks: [STATE_APPLIED, { ...STATE_APPLIED, position: 1 }],
        result: resultWith(),
      })
    ).rejects.toThrow(/duplicate rule pack id/);

    expect(mockReviewCreate).not.toHaveBeenCalled();
  });

  it("throws before ever calling tx.review.create() when appliedRulePacks has a duplicate position (constraint-safe construction)", async () => {
    await expect(
      persistReviewResult({
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        appliedRulePacks: [STATE_APPLIED, { ...LOCAL_APPLIED, position: 0 }],
        result: resultWith(),
      })
    ).rejects.toThrow(/duplicate applied-pack position/);

    expect(mockReviewCreate).not.toHaveBeenCalled();
  });

  it("rolls back the whole transaction (never calls tx.submission.update()) when the nested ReviewRulePack create fails at the DB level (atomicity)", async () => {
    const dbConstraintError = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
    });
    mockReviewCreate.mockRejectedValue(dbConstraintError);

    await expect(
      persistReviewResult({
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        appliedRulePacks: [STATE_APPLIED],
        result: resultWith(),
      })
    ).rejects.toBe(dbConstraintError);

    expect(mockSubmissionUpdate).not.toHaveBeenCalled();
  });
});

describe("persistReviewResult — JURISDICTION_RULE evidence persistence (Commit 2)", () => {
  const RULE_EVIDENCE = {
    id: "rule:california:building-adu:setback",
    type: "JURISDICTION_RULE" as const,
    label: "ADU Setback — State Maximum — Gov. Code §§ 66314(d)(7), 66321(b)(3)",
    value: "Legal effect: AGENCY_LIMIT\nRule: A local agency cannot require more than a 4-foot side/rear setback...",
    sourceUrl:
      "https://leginfo.legislature.ca.gov/faces/codes_displaySection.xhtml?lawCode=GOV&sectionNum=66314.",
    sourceName: "California Government Code",
  };

  it("persists a resolved JURISDICTION_RULE evidence snapshot exactly as provided, including server-controlled sourceUrl/sourceName", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [STATE_APPLIED],
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Setback",
            description: "Local agency requires a stricter setback than the state maximum allows.",
            codeReference: null,
            evidenceRefs: ["rule:california:building-adu:setback"],
            evidence: [RULE_EVIDENCE],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: { create: [expect.objectContaining({ evidence: [RULE_EVIDENCE] })] },
        }),
      })
    );
  });

  it("a stray model-authored source-like field on the issue never overrides the persisted server-controlled sourceUrl", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [STATE_APPLIED],
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Setback",
            description: "Local agency requires a stricter setback than the state maximum allows.",
            codeReference: null,
            evidenceRefs: ["rule:california:building-adu:setback"],
            evidence: [RULE_EVIDENCE],
            // Simulated extraneous/malformed model output that must never
            // reach persisted evidence — persistReviewCore() only ever
            // writes issue.evidence (the server-resolved catalog snapshot),
            // never any other field on the issue object.
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            ...({ sourceUrl: "https://example.com/fabricated-source" } as any),
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [
              expect.objectContaining({
                evidence: [expect.objectContaining({ sourceUrl: RULE_EVIDENCE.sourceUrl })],
              }),
            ],
          },
        }),
      })
    );
  });

  it("mixed evidence: an issue citing one SCOPE_FACT and one JURISDICTION_RULE together persists both, in order", async () => {
    const SCOPE_EVIDENCE = {
      id: "scope:scopeOfWork",
      type: "SCOPE_FACT" as const,
      label: "Scope of work",
      value: SUBMISSION.scopeOfWork,
    };

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      appliedRulePacks: [STATE_APPLIED],
      result: resultWith({
        issues: [
          {
            severity: "MAJOR",
            category: "Setback",
            description: "Scope states a local setback stricter than the state maximum.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork", "rule:california:building-adu:setback"],
            evidence: [SCOPE_EVIDENCE, RULE_EVIDENCE],
          },
        ],
      }),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          issues: {
            create: [expect.objectContaining({ evidence: [SCOPE_EVIDENCE, RULE_EVIDENCE] })],
          },
        }),
      })
    );
  });
});

const CLAIMED_JOB = { id: "job-1", lockedBy: "worker-1", attempts: 1 };

describe("persistReviewResultAndCompleteJob — atomic job completion, ownership guard succeeds", () => {
  it("marks the ReviewJob SUCCEEDED inside the same transaction as the Review/Submission writes, via an ownership-guarded updateMany", async () => {
    const callOrder: string[] = [];
    mockReviewCreate.mockImplementation(async () => {
      callOrder.push("review.create");
    });
    mockSubmissionUpdate.mockImplementation(async () => {
      callOrder.push("submission.update");
    });
    mockReviewJobUpdateMany.mockImplementation(async () => {
      callOrder.push("reviewJob.updateMany");
      return { count: 1 };
    });

    await persistReviewResultAndCompleteJob(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        result: resultWith(),
      },
      CLAIMED_JOB
    );

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(callOrder).toEqual(["review.create", "submission.update", "reviewJob.updateMany"]);
    expect(mockReviewJobUpdateMany).toHaveBeenCalledWith({
      where: { id: "job-1", status: "RUNNING", lockedBy: "worker-1", attempts: 1 },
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

describe("persistReviewResultAndCompleteJob — ownership guard misses (superseded attempt)", () => {
  it("throws ReviewJobOwnershipLostError and the whole $transaction call rejects when the guarded update matches zero rows", async () => {
    mockReviewJobUpdateMany.mockResolvedValue({ count: 0 });

    await expect(
      persistReviewResultAndCompleteJob(
        {
          workspaceId: "ws-1",
          submissionId: "sub-1",
          submission: SUBMISSION,
          reviewProfileId: "building-adu",
          reviewProfileVersion: "v1",
          result: resultWith(),
        },
        CLAIMED_JOB
      )
    ).rejects.toBeInstanceOf(ReviewJobOwnershipLostError);

    // The mocked $transaction() implementation `await`s the callback inline
    // (see beforeEach above), so a throw from inside the callback rejects
    // the outer $transaction() promise directly — this is the mocked-test
    // analogue of "the whole transaction rolled back": we can't observe a
    // real Postgres ROLLBACK here, only that the transaction callback threw
    // and the $transaction() call itself rejected rather than resolving,
    // which is exactly the condition that causes Prisma to roll back for
    // real against Postgres.
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it("does not retry via the P2034 serialization-conflict loop — it is not a PrismaClientKnownRequestError", async () => {
    mockReviewJobUpdateMany.mockResolvedValue({ count: 0 });

    await expect(
      persistReviewResultAndCompleteJob(
        {
          workspaceId: "ws-1",
          submissionId: "sub-1",
          submission: SUBMISSION,
          reviewProfileId: "building-adu",
          reviewProfileVersion: "v1",
          result: resultWith(),
        },
        CLAIMED_JOB
      )
    ).rejects.toThrow();

    // Only one attempt — proves the ownership-lost error propagated
    // immediately rather than being swept into the P2034 retry
    // loop that persistReviewCore() uses for genuine serialization conflicts.
    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });

  it("still attempts the Review/Submission writes before the ownership check runs (they are staged in the same callback, then rolled back together)", async () => {
    mockReviewJobUpdateMany.mockResolvedValue({ count: 0 });

    await expect(
      persistReviewResultAndCompleteJob(
        {
          workspaceId: "ws-1",
          submissionId: "sub-1",
          submission: SUBMISSION,
          reviewProfileId: "building-adu",
          reviewProfileVersion: "v1",
          result: resultWith(),
        },
        CLAIMED_JOB
      )
    ).rejects.toBeInstanceOf(ReviewJobOwnershipLostError);

    // These calls did happen against the mocked tx client, staged inside the
    // same transaction callback as the failed ownership check — in a real
    // Postgres transaction this is exactly what gets rolled back when the
    // callback throws. A mocked test cannot independently confirm "no row
    // is left committed" beyond this: that guarantee comes from Postgres
    // transaction semantics, which this test does not execute.
    expect(mockReviewCreate).toHaveBeenCalledTimes(1);
    expect(mockSubmissionUpdate).toHaveBeenCalledTimes(1);
  });
});

describe("SERIALIZABLE conflict retry (P2034)", () => {
  let waits: number[];

  beforeEach(() => {
    waits = [];
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms: number) => {
      waits.push(ms);
      queueMicrotask(run);
    }) as unknown as typeof setTimeout);
  });
  afterEach(() => vi.restoreAllMocks());

  const save = (job?: { id: string; lockedBy: string; attempts: number }) => {
    const params = {
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith(),
    };
    return job ? persistReviewResultAndCompleteJob(params, job) : persistReviewResult(params);
  };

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
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith(),
    });

    expect(mockTransaction).toHaveBeenCalledTimes(2);
    expect(mockReviewCreate).toHaveBeenCalledTimes(1);
  });

  it("waits longer after each conflict, up to a second, and rethrows after 10 tries", async () => {
    mockTransaction.mockImplementation(async () => {
      throw p2034();
    });

    await expect(save()).rejects.toMatchObject({ code: "P2034" });

    expect(mockTransaction).toHaveBeenCalledTimes(10);
    // Math.random() is fixed at 0.5, so each wait is half its limit
    expect(waits).toEqual([50, 100, 200, 400, 500, 500, 500, 500, 500]);
  });

  it("counts revisions again on every try, so a review saved in between isn't overwritten or skipped", async () => {
    mockCount.mockResolvedValueOnce(4).mockResolvedValueOnce(5);
    mockReviewCreate.mockRejectedValueOnce(p2034()).mockResolvedValueOnce({});

    await save();

    expect(mockReviewCreate.mock.calls.map(([{ data }]) => data.revisionNumber)).toEqual([5, 6]);
  });

  it("checks ownership again on every try, and stops when another attempt took the job during the wait", async () => {
    mockReviewJobUpdateMany.mockRejectedValueOnce(p2034()).mockResolvedValueOnce({ count: 0 });

    await expect(save({ id: "job-1", lockedBy: "worker-a", attempts: 1 })).rejects.toBeInstanceOf(ReviewJobOwnershipLostError);

    expect(mockTransaction).toHaveBeenCalledTimes(2);
    for (const [{ where }] of mockReviewJobUpdateMany.mock.calls) {
      expect(where).toEqual({ id: "job-1", status: "RUNNING", lockedBy: "worker-a", attempts: 1 });
    }
  });

  it("stops when the submission was deleted during the wait", async () => {
    const gone = new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", { code: "P2003", clientVersion: "test" });
    mockReviewCreate.mockRejectedValueOnce(p2034()).mockRejectedValueOnce(gone);

    await expect(save()).rejects.toBe(gone);

    expect(mockTransaction).toHaveBeenCalledTimes(2);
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
        reviewProfileId: "building-adu",
        reviewProfileVersion: "v1",
        result: resultWith(),
      })
    ).rejects.toBe(otherError);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
  });
});

describe("persistReviewResult / persistReviewResultAndCompleteJob — review profile provenance", () => {
  it("persists the given reviewProfileId/reviewProfileVersion on the Review row via persistReviewResult", async () => {
    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "electrical",
      reviewProfileVersion: "v1",
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewProfileId: "electrical",
          reviewProfileVersion: "v1",
        }),
      })
    );
  });

  it("persists the same reviewProfileId/reviewProfileVersion via persistReviewResultAndCompleteJob (worker path), through the same shared core", async () => {
    await persistReviewResultAndCompleteJob(
      {
        workspaceId: "ws-1",
        submissionId: "sub-1",
        submission: SUBMISSION,
        reviewProfileId: "electrical",
        reviewProfileVersion: "v1",
        result: resultWith(),
      },
      CLAIMED_JOB
    );

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewProfileId: "electrical",
          reviewProfileVersion: "v1",
        }),
      })
    );
  });

  it("persists the exact reviewProfileId/reviewProfileVersion passed in, NOT one re-derived by calling selectProfile() against the submission's own permitType/projectType at persistence time", async () => {
    // SUBMISSION is BUILDING/NEW_CONSTRUCTION — selectProfile() against it
    // would resolve to the "building-new-construction" profile. Here we
    // simulate a caller that actually ran the review under a DIFFERENT
    // profile (e.g. because the submission's permit/project type was
    // reclassified between review time and now) and assert the ORIGINALLY-
    // SELECTED profile's id/version is what gets persisted — proving
    // persistReviewCore() never re-derives it from current Submission state.
    const { selectProfile } = await import("../../ai/review-profiles");
    const currentlyResolvedProfile = selectProfile(SUBMISSION.permitType, SUBMISSION.projectType);
    expect(currentlyResolvedProfile.id).toBe("building-new-construction");

    await persistReviewResult({
      workspaceId: "ws-1",
      submissionId: "sub-1",
      submission: SUBMISSION,
      reviewProfileId: "building-adu",
      reviewProfileVersion: "v1",
      result: resultWith(),
    });

    expect(mockReviewCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          reviewProfileId: "building-adu",
          reviewProfileVersion: "v1",
        }),
      })
    );
  });
});
