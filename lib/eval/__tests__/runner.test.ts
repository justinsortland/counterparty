import { describe, it, expect, vi, beforeEach } from "vitest";
import type { BenchmarkCase } from "../types";
import type { ReviewResult } from "../../ai/reviewer";

// ---------------------------------------------------------------------------
// runner.ts calls runReview() (the real Anthropic-calling function) directly.
// We mock it here so these tests never touch the network and can control
// exactly which repeats "succeed" vs "fail" production validation.
// selectProfile() is left real (pure, no side effects) so profile/required-
// document wiring is exercised as in production.
// ---------------------------------------------------------------------------

const { mockRunReview } = vi.hoisted(() => ({ mockRunReview: vi.fn() }));

vi.mock("../../ai/reviewer", () => ({
  runReview: mockRunReview,
  REVIEW_MODEL: "mock-model",
  PROMPT_VERSION: "mock-version",
  MOCK_REVIEWER: true,
}));

const { runBenchmark } = await import("../runner");

function makeCase(overrides: Partial<BenchmarkCase> = {}): BenchmarkCase {
  return {
    id: "fixture-case",
    description: "Fixture case for runner tests",
    title: "Test Panel Upgrade",
    address: "123 Test St",
    jurisdiction: "Testville, CA",
    permitType: "ELECTRICAL",
    projectType: "NEW_CONSTRUCTION",
    scopeOfWork: "Upgrade panel.",
    reviewContext: null,
    artifacts: [],
    expected: {
      verdict: "CONDITIONAL",
      verdictLabelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED",
      missingDocs: [],
    },
    ...overrides,
  };
}

function reviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    verdict: "CONDITIONAL",
    summary: "Looks mostly fine.",
    missingDocs: [],
    issues: [],
    rawPayload: {},
    ...overrides,
  };
}

beforeEach(() => {
  mockRunReview.mockReset();
});

describe("runBenchmark — CaseResult profile provenance", () => {
  it("populates profileId/profileVersion on the CaseResult from the real selectProfile()/REVIEW_PROFILES_VERSION", async () => {
    const { REVIEW_PROFILES_VERSION } = await import("../../ai/review-profiles");
    mockRunReview.mockResolvedValue(reviewResult());

    const run = await runBenchmark([makeCase()], { repeats: 1 });

    expect(run.caseResults[0].profileId).toBe("electrical");
    expect(run.caseResults[0].profileVersion).toBe(REVIEW_PROFILES_VERSION);
  });
});

describe("runBenchmark — multi-pack provenance plumbing (Commit 3): resolvedJurisdictionId/resolutionStatus pass-through", () => {
  it("passes a case's resolvedJurisdictionId/resolutionStatus straight through onto the ReviewInput given to runReview()", async () => {
    mockRunReview.mockResolvedValue(reviewResult());

    await runBenchmark(
      [makeCase({ resolvedJurisdictionId: "us-ca-los-angeles-county", resolutionStatus: "USER_CONFIRMED" })],
      { repeats: 1 }
    );

    expect(mockRunReview).toHaveBeenCalledWith(
      expect.objectContaining({
        resolvedJurisdictionId: "us-ca-los-angeles-county",
        resolutionStatus: "USER_CONFIRMED",
      })
    );
  });

  it("defaults to null/UNRESOLVED when a case omits resolvedJurisdictionId/resolutionStatus (no LOCAL-pack eligibility fabricated from raw case data)", async () => {
    mockRunReview.mockResolvedValue(reviewResult());

    await runBenchmark([makeCase()], { repeats: 1 });

    expect(mockRunReview).toHaveBeenCalledWith(
      expect.objectContaining({ resolvedJurisdictionId: null, resolutionStatus: "UNRESOLVED" })
    );
  });
});

describe("runBenchmark — Coastal Zone gating plumbing: applicabilityFacts pass-through", () => {
  it("passes a case's synthetic applicabilityFacts straight through onto the ReviewInput given to runReview()", async () => {
    mockRunReview.mockResolvedValue(reviewResult());

    await runBenchmark([makeCase({ applicabilityFacts: { "coastal-zone": "OUTSIDE" } })], { repeats: 1 });

    expect(mockRunReview).toHaveBeenCalledWith(
      expect.objectContaining({ applicabilityFacts: { "coastal-zone": "OUTSIDE" } })
    );
  });

  it("passes undefined when a case omits applicabilityFacts (same 'nothing fabricated' default as resolvedJurisdictionId/resolutionStatus)", async () => {
    mockRunReview.mockResolvedValue(reviewResult());

    await runBenchmark([makeCase()], { repeats: 1 });

    expect(mockRunReview).toHaveBeenCalledWith(expect.objectContaining({ applicabilityFacts: undefined }));
  });
});

describe("runBenchmark — case selection", () => {
  it("runs only the matching case when options.caseId is provided", async () => {
    mockRunReview.mockResolvedValue(reviewResult());
    const cases = [makeCase({ id: "case-a" }), makeCase({ id: "case-b" })];

    const run = await runBenchmark(cases, { repeats: 1, caseId: "case-b" });

    expect(run.cases).toHaveLength(1);
    expect(run.cases[0].id).toBe("case-b");
    expect(run.caseResults).toHaveLength(1);
    expect(run.metrics.perCase).toHaveLength(1);
    expect(mockRunReview).toHaveBeenCalledTimes(1);
  });

  it("throws a descriptive error when options.caseId matches no case", async () => {
    const cases = [makeCase({ id: "case-a" })];

    await expect(runBenchmark(cases, { caseId: "does-not-exist" })).rejects.toThrow(
      /No benchmark case found with id "does-not-exist"/
    );
    expect(mockRunReview).not.toHaveBeenCalled();
  });
});

describe("runBenchmark — insufficient-data consistency (not defaulted to 100%)", () => {
  it("reports per-case and mean consistency as null when only 1 valid repeat exists", async () => {
    mockRunReview.mockResolvedValue(reviewResult());
    const run = await runBenchmark([makeCase()], { repeats: 1 });

    const caseMetrics = run.metrics.perCase[0];
    expect(caseMetrics.issueLevelConsistency.insufficientData).toBe(true);
    expect(caseMetrics.issueLevelConsistency.agreementRate).toBeNull();
    expect(run.metrics.meanIssueLevelConsistencyAgreementRate).toBeNull();
  });

  it("computes a real (non-null) consistency rate once >= 2 valid repeats exist", async () => {
    mockRunReview.mockResolvedValue(reviewResult());
    const run = await runBenchmark([makeCase()], { repeats: 3 });

    const caseMetrics = run.metrics.perCase[0];
    expect(caseMetrics.issueLevelConsistency.insufficientData).toBe(false);
    expect(caseMetrics.issueLevelConsistency.agreementRate).toBe(1);
    expect(run.metrics.meanIssueLevelConsistencyAgreementRate).toBe(1);
  });

  it("treats a thrown production-validation error as a failed repeat rather than aborting the case, and still reports null consistency when fewer than 2 repeats validate", async () => {
    mockRunReview
      .mockRejectedValueOnce(new Error("Review parsing failed: invalid JSON"))
      .mockResolvedValueOnce(reviewResult())
      .mockRejectedValueOnce(new Error("Review parsing failed: invalid JSON"));

    const run = await runBenchmark([makeCase()], { repeats: 3 });

    const caseResult = run.caseResults[0];
    expect(caseResult.repeats.map((r) => r.validationSucceeded)).toEqual([false, true, false]);

    const caseMetrics = run.metrics.perCase[0];
    expect(caseMetrics.validationSuccessRate).toBeCloseTo(1 / 3);
    expect(caseMetrics.issueLevelConsistency.insufficientData).toBe(true);
    expect(caseMetrics.issueLevelConsistency.agreementRate).toBeNull();
    expect(run.metrics.meanIssueLevelConsistencyAgreementRate).toBeNull();
  });
});

describe("runBenchmark — evidence-label grounding wiring (Commit 3)", () => {
  it("reports the null/'not measured' shape for a case with no expected.issueEvidence at all (old-fixture-shaped case, undefined not an empty array)", async () => {
    mockRunReview.mockResolvedValue(reviewResult());
    const run = await runBenchmark([makeCase()], { repeats: 1 });

    const caseMetrics = run.metrics.perCase[0];
    expect(caseMetrics.evidenceLabelGrounding?.instances).toBe(0);
    expect(caseMetrics.evidenceLabelGrounding?.meanPrecision).toBeNull();
    expect(run.metrics.overallEvidenceLabelGrounding?.instances).toBe(0);
    expect(run.metrics.overallEvidenceLabelGrounding?.meanPrecision).toBeNull();
  });

  it("reports the null shape even when a case DOES carry issueEvidence labels, as long as none are HUMAN_REVIEWED", async () => {
    mockRunReview.mockResolvedValue(
      reviewResult({
        issues: [
          {
            severity: "MAJOR",
            category: "Structural",
            description: "No structural calculations provided for load-bearing elements affecting the addition.",
            codeReference: null,
            evidenceRefs: ["scope:scopeOfWork"],
          },
        ],
      })
    );
    const benchCase = makeCase({
      expected: {
        verdict: "CONDITIONAL",
        verdictLabelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED",
        missingDocs: [],
        issueEvidence: [
          {
            severity: "MAJOR",
            category: "Structural",
            description: "No structural calculations provided for load-bearing elements affecting the addition.",
            codeReference: null,
            requiredEvidenceIds: ["scope:scopeOfWork"],
            acceptableEvidenceIds: ["scope:scopeOfWork"],
            labelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED",
          },
        ],
      },
    });

    const run = await runBenchmark([benchCase], { repeats: 1 });

    const caseMetrics = run.metrics.perCase[0];
    expect(caseMetrics.evidenceLabelGrounding?.instances).toBe(0);
    expect(caseMetrics.evidenceLabelGrounding?.meanPrecision).toBeNull();
  });
});

describe("runBenchmark — aggregation edge cases", () => {
  it("aggregates over an empty case list without NaN or misleading defaults", async () => {
    const run = await runBenchmark([], {});

    expect(run.metrics.overallValidationSuccessRate).toBe(0);
    expect(run.metrics.overallVerdictAccuracy).toMatchObject({ total: 0, correct: 0, accuracy: 0 });
    expect(run.metrics.overallMissingDocMetrics).toMatchObject({
      instances: 0,
      precision: 1,
      recall: 1,
      f1: 1,
    });
    expect(run.metrics.meanIssueLevelConsistencyAgreementRate).toBeNull();
    expect(run.metrics.perCase).toHaveLength(0);
    expect(mockRunReview).not.toHaveBeenCalled();
  });

  it("handles zero repeats for a case without NaN in missing-doc mean or validation rate", async () => {
    const run = await runBenchmark([makeCase()], { repeats: 0 });

    const caseMetrics = run.metrics.perCase[0];
    expect(caseMetrics.validationSuccessRate).toBe(0);
    expect(caseMetrics.missingDocMean).toEqual({ precision: 0, recall: 0, f1: 0 });
    expect(caseMetrics.issueLevelConsistency.insufficientData).toBe(true);
    expect(caseMetrics.issueLevelConsistency.agreementRate).toBeNull();
    expect(mockRunReview).not.toHaveBeenCalled();
  });

  it("excludes an insufficient-data case's null agreementRate from the run-level mean instead of coercing it to a number", async () => {
    // One case validates on every repeat (agreementRate real), the other
    // fails validation on all-but-one repeat (agreementRate null). Both
    // share the same repeats count since runBenchmark applies one repeats
    // value per run; the second case's shortage comes from validation
    // failures rather than a smaller repeats count.
    mockRunReview
      .mockResolvedValueOnce(reviewResult())
      .mockResolvedValueOnce(reviewResult())
      .mockResolvedValueOnce(reviewResult())
      .mockRejectedValueOnce(new Error("Review parsing failed: invalid JSON"))
      .mockResolvedValueOnce(reviewResult())
      .mockRejectedValueOnce(new Error("Review parsing failed: invalid JSON"));

    const cases = [makeCase({ id: "reliable-case" }), makeCase({ id: "flaky-case" })];
    const run = await runBenchmark(cases, { repeats: 3 });

    const reliable = run.metrics.perCase.find((c) => c.caseId === "reliable-case")!;
    const flaky = run.metrics.perCase.find((c) => c.caseId === "flaky-case")!;

    expect(reliable.issueLevelConsistency.insufficientData).toBe(false);
    expect(reliable.issueLevelConsistency.agreementRate).toBe(1);
    expect(flaky.issueLevelConsistency.insufficientData).toBe(true);
    expect(flaky.issueLevelConsistency.agreementRate).toBeNull();

    // Mean should equal the single real (non-null) rate, not be pulled down
    // (or up) by treating the flaky case's null as 0 or 1.
    expect(run.metrics.meanIssueLevelConsistencyAgreementRate).toBe(1);
  });
});
