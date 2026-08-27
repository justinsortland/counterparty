import { describe, it, expect } from "vitest";
import type { ReviewVerdict } from "@prisma/client";
import {
  aggregateEvidenceCoverage,
  aggregateEvidenceRefsPerIssue,
  aggregateGroundingValidationFailureRate,
  aggregateMissingDocMetrics,
  aggregatePairwiseAgreement,
  aggregateVerdictSeverityConsistency,
  computeEvidenceConsistency,
  computeEvidenceCoverage,
  computeEvidenceRefsPerIssue,
  computeGroundingValidationFailureRate,
  computeIssueLevelConsistency,
  computeMissingDocMetrics,
  computeMissingDocSetConsistency,
  computeValidationSuccessRate,
  computeVerdictAccuracy,
  computeVerdictPairwiseConsistency,
  computeVerdictSeverityConsistency,
  impliedVerdictFromSeverities,
  isGroundingValidationFailure,
  jaccardSimilarity,
  type VerdictPrediction,
} from "../metrics";
import type { DeltaIssue } from "../../ai/review-delta";

const REQUIRED_DOCS = [
  "Floor plans with dimensions and room labels",
  "Elevations (if exterior changes are involved)",
  "Electrical plan (if panel or circuit changes)",
];

function issue(overrides: Partial<DeltaIssue> = {}): DeltaIssue {
  return {
    severity: "MAJOR",
    category: "Structural Documentation",
    description: "No structural calculations provided for load-bearing elements affecting the addition.",
    codeReference: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// computeMissingDocMetrics
// ---------------------------------------------------------------------------

describe("computeMissingDocMetrics", () => {
  it("scores both-empty as perfect (nothing expected, nothing predicted)", () => {
    const r = computeMissingDocMetrics([], [], REQUIRED_DOCS);
    expect(r).toMatchObject({ precision: 1, recall: 1, f1: 1 });
    expect(r.truePositives).toHaveLength(0);
    expect(r.falsePositives).toHaveLength(0);
    expect(r.falseNegatives).toHaveLength(0);
  });

  it("no expected missing docs but some predicted — all false positives, recall vacuously 1", () => {
    const r = computeMissingDocMetrics([], ["Elevations (if exterior changes are involved)"], REQUIRED_DOCS);
    expect(r.precision).toBe(0);
    expect(r.recall).toBe(1);
    expect(r.f1).toBe(0);
    expect(r.falsePositives).toHaveLength(1);
    expect(r.falseNegatives).toHaveLength(0);
  });

  it("no predicted missing docs but some expected — all false negatives, precision vacuously 1", () => {
    const r = computeMissingDocMetrics(
      ["Floor plans with dimensions and room labels"],
      [],
      REQUIRED_DOCS
    );
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(0);
    expect(r.f1).toBe(0);
    expect(r.falseNegatives).toHaveLength(1);
    expect(r.falsePositives).toHaveLength(0);
  });

  it("partial overlap — correct P/R/F1", () => {
    const r = computeMissingDocMetrics(
      ["Floor plans with dimensions and room labels", "Elevations (if exterior changes are involved)"],
      ["Floor plans with dimensions and room labels", "Electrical plan (if panel or circuit changes)"],
      REQUIRED_DOCS
    );
    // tp=1 (floor plans), fp=1 (electrical), fn=1 (elevations)
    expect(r.precision).toBeCloseTo(0.5);
    expect(r.recall).toBeCloseTo(0.5);
    expect(r.f1).toBeCloseTo(0.5);
  });

  it("canonicalizes phrasing variants and dedupes so they count as one match", () => {
    const r = computeMissingDocMetrics(
      ["Elevations (if exterior changes are involved)"],
      // free-form phrasing + an exact duplicate — both should canonicalize to the
      // same required-document string and collapse to a single true positive
      ["elevations", "Elevations (if exterior changes are involved)"],
      REQUIRED_DOCS
    );
    expect(r.truePositives).toHaveLength(1);
    expect(r.falsePositives).toHaveLength(0);
    expect(r.falseNegatives).toHaveLength(0);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
  });
});

describe("aggregateMissingDocMetrics", () => {
  it("micro-aggregates counts across instances rather than averaging rates", () => {
    const a = computeMissingDocMetrics([], [], REQUIRED_DOCS); // tp0 fp0 fn0
    const b = computeMissingDocMetrics(
      ["Floor plans with dimensions and room labels"],
      [],
      REQUIRED_DOCS
    ); // tp0 fp0 fn1
    const agg = aggregateMissingDocMetrics([a, b]);
    expect(agg.instances).toBe(2);
    expect(agg.falseNegativeCount).toBe(1);
    expect(agg.truePositiveCount).toBe(0);
    expect(agg.falsePositiveCount).toBe(0);
    expect(agg.recall).toBe(0); // 0 tp / (0 tp + 1 fn)
    expect(agg.precision).toBe(1); // no predictions at all across both instances
  });

  it("returns vacuous perfect scores for an empty instance list", () => {
    const agg = aggregateMissingDocMetrics([]);
    expect(agg).toMatchObject({ instances: 0, precision: 1, recall: 1, f1: 1 });
  });
});

// ---------------------------------------------------------------------------
// computeVerdictAccuracy
// ---------------------------------------------------------------------------

describe("computeVerdictAccuracy", () => {
  it("builds a full confusion matrix across all 3 verdict values plus INVALID", () => {
    const predictions: VerdictPrediction[] = [
      { expected: "LIKELY_APPROVE", predicted: "LIKELY_APPROVE" },
      { expected: "LIKELY_APPROVE", predicted: "CONDITIONAL" },
      { expected: "CONDITIONAL", predicted: "CONDITIONAL" },
      { expected: "CONDITIONAL", predicted: "LIKELY_REJECT" },
      { expected: "LIKELY_REJECT", predicted: "LIKELY_REJECT" },
      { expected: "LIKELY_REJECT", predicted: null }, // malformed output
    ];

    const r = computeVerdictAccuracy(predictions);

    expect(r.total).toBe(6);
    expect(r.correct).toBe(3);
    expect(r.accuracy).toBeCloseTo(0.5);

    expect(r.confusionMatrix.LIKELY_APPROVE.LIKELY_APPROVE).toBe(1);
    expect(r.confusionMatrix.LIKELY_APPROVE.CONDITIONAL).toBe(1);
    expect(r.confusionMatrix.CONDITIONAL.CONDITIONAL).toBe(1);
    expect(r.confusionMatrix.CONDITIONAL.LIKELY_REJECT).toBe(1);
    expect(r.confusionMatrix.LIKELY_REJECT.LIKELY_REJECT).toBe(1);
    expect(r.confusionMatrix.LIKELY_REJECT.INVALID).toBe(1);

    // Every other cell should be zero
    const verdicts: ReviewVerdict[] = ["LIKELY_APPROVE", "CONDITIONAL", "LIKELY_REJECT"];
    let totalCounted = 0;
    for (const expected of verdicts) {
      for (const predicted of [...verdicts, "INVALID"] as const) {
        totalCounted += r.confusionMatrix[expected][predicted];
      }
    }
    expect(totalCounted).toBe(6);
  });

  it("returns 0 accuracy (not NaN) for an empty prediction set", () => {
    const r = computeVerdictAccuracy([]);
    expect(r.total).toBe(0);
    expect(r.accuracy).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// computeValidationSuccessRate
// ---------------------------------------------------------------------------

describe("computeValidationSuccessRate", () => {
  it("computes the fraction of repeats that survived production validation", () => {
    const rate = computeValidationSuccessRate([
      { validationSucceeded: true },
      { validationSucceeded: true },
      { validationSucceeded: false },
      { validationSucceeded: true },
    ]);
    expect(rate).toBeCloseTo(0.75);
  });

  it("returns 0 for an empty result set", () => {
    expect(computeValidationSuccessRate([])).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// computeIssueLevelConsistency (renamed from computeConsistency)
//
// Regression test: assertions are IDENTICAL to the pre-rename computeConsistency
// suite — only the function name changed, to confirm the rename did not alter
// behavior.
// ---------------------------------------------------------------------------

describe("computeIssueLevelConsistency", () => {
  it("flags insufficient data with fewer than 2 valid repeats, reporting agreementRate as null (not a perfect-agreement default)", () => {
    const r = computeIssueLevelConsistency([{ verdict: "LIKELY_APPROVE", issues: [], missingDocs: [] }]);
    expect(r.insufficientData).toBe(true);
    expect(r.pairs).toBe(0);
    expect(r.agreementRate).toBeNull();
  });

  it("scores 3 identical repeats as full agreement (3 pairs)", () => {
    const repeat = { verdict: "CONDITIONAL" as const, issues: [issue()], missingDocs: ["Elevations"] };
    const r = computeIssueLevelConsistency([repeat, repeat, repeat]);
    expect(r.insufficientData).toBe(false);
    expect(r.pairs).toBe(3);
    expect(r.agreementPairs).toBe(3);
    expect(r.agreementRate).toBe(1);
  });

  it("counts a verdict mismatch between two repeats as disagreement even with identical issues", () => {
    const a = { verdict: "CONDITIONAL" as const, issues: [issue()], missingDocs: [] };
    const b = { verdict: "LIKELY_REJECT" as const, issues: [issue()], missingDocs: [] };
    const r = computeIssueLevelConsistency([a, b]);
    expect(r.pairs).toBe(1);
    expect(r.agreementPairs).toBe(0);
    expect(r.agreementRate).toBe(0);
  });

  it("counts an introduced/resolved issue (per computeDelta) as disagreement despite matching verdicts", () => {
    const a = { verdict: "CONDITIONAL" as const, issues: [issue()], missingDocs: [] };
    const b = {
      verdict: "CONDITIONAL" as const,
      issues: [issue({ category: "Energy Compliance", description: "Title 24 forms not referenced anywhere in the submittal package for this remodel." })],
      missingDocs: [],
    };
    const r = computeIssueLevelConsistency([a, b]);
    expect(r.agreementPairs).toBe(0);
  });

  it("computes partial agreement across mixed pairs (2 of 3 pairs agree)", () => {
    const stable = { verdict: "LIKELY_APPROVE" as const, issues: [], missingDocs: [] };
    const outlier = { verdict: "CONDITIONAL" as const, issues: [issue()], missingDocs: [] };
    const r = computeIssueLevelConsistency([stable, stable, outlier]);
    // pairs: (stable,stable) agree, (stable,outlier) disagree, (stable,outlier) disagree
    expect(r.pairs).toBe(3);
    expect(r.agreementPairs).toBe(1);
    expect(r.agreementRate).toBeCloseTo(1 / 3);
  });
});

// ---------------------------------------------------------------------------
// computeVerdictPairwiseConsistency
// ---------------------------------------------------------------------------

describe("computeVerdictPairwiseConsistency", () => {
  it("flags insufficient data with fewer than 2 repeats", () => {
    const r = computeVerdictPairwiseConsistency([{ verdict: "LIKELY_APPROVE" }]);
    expect(r.insufficientData).toBe(true);
    expect(r.pairs).toBe(0);
    expect(r.agreementRate).toBeNull();
  });

  it("3 valid repeats produce 3 pairs; 2 agree, 1 disagrees -> 2/3", () => {
    const r = computeVerdictPairwiseConsistency([
      { verdict: "CONDITIONAL" },
      { verdict: "CONDITIONAL" },
      { verdict: "LIKELY_REJECT" },
    ]);
    // pairs: (0,1) agree, (0,2) disagree, (1,2) disagree
    expect(r.pairs).toBe(3);
    expect(r.agreementPairs).toBe(1);
    expect(r.agreementRate).toBeCloseTo(1 / 3);
  });

  it("all-agree -> 1.0", () => {
    const r = computeVerdictPairwiseConsistency([
      { verdict: "LIKELY_APPROVE" },
      { verdict: "LIKELY_APPROVE" },
      { verdict: "LIKELY_APPROVE" },
    ]);
    expect(r.pairs).toBe(3);
    expect(r.agreementPairs).toBe(3);
    expect(r.agreementRate).toBe(1);
  });

  it("all-disagree -> 0.0", () => {
    const r = computeVerdictPairwiseConsistency([
      { verdict: "LIKELY_APPROVE" },
      { verdict: "CONDITIONAL" },
      { verdict: "LIKELY_REJECT" },
    ]);
    expect(r.pairs).toBe(3);
    expect(r.agreementPairs).toBe(0);
    expect(r.agreementRate).toBe(0);
  });

  it("ignores issues/missingDocs entirely — only the verdict field is compared", () => {
    const r = computeVerdictPairwiseConsistency([{ verdict: "CONDITIONAL" }, { verdict: "CONDITIONAL" }]);
    expect(r.agreementRate).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// computeMissingDocSetConsistency
// ---------------------------------------------------------------------------

describe("computeMissingDocSetConsistency", () => {
  it("flags insufficient data with fewer than 2 repeats", () => {
    const r = computeMissingDocSetConsistency([{ missingDocs: [] }], REQUIRED_DOCS);
    expect(r.insufficientData).toBe(true);
    expect(r.agreementRate).toBeNull();
  });

  it("treats differently-phrased labels that canonicalize to the same required doc as agreement", () => {
    const r = computeMissingDocSetConsistency(
      [
        { missingDocs: ["elevations"] },
        { missingDocs: ["Elevations (if exterior changes are involved)"] },
      ],
      REQUIRED_DOCS
    );
    expect(r.pairs).toBe(1);
    expect(r.agreementPairs).toBe(1);
    expect(r.agreementRate).toBe(1);
  });

  it("flags a genuine set difference as disagreement", () => {
    const r = computeMissingDocSetConsistency(
      [
        { missingDocs: ["Floor plans with dimensions and room labels"] },
        { missingDocs: ["Electrical plan (if panel or circuit changes)"] },
      ],
      REQUIRED_DOCS
    );
    expect(r.pairs).toBe(1);
    expect(r.agreementPairs).toBe(0);
    expect(r.agreementRate).toBe(0);
  });

  it("scores empty-set-vs-empty-set as agreement", () => {
    const r = computeMissingDocSetConsistency([{ missingDocs: [] }, { missingDocs: [] }], REQUIRED_DOCS);
    expect(r.pairs).toBe(1);
    expect(r.agreementPairs).toBe(1);
    expect(r.agreementRate).toBe(1);
  });

  it("requires exact set equality — a superset is a disagreement, not partial credit", () => {
    const r = computeMissingDocSetConsistency(
      [
        { missingDocs: ["Floor plans with dimensions and room labels"] },
        {
          missingDocs: [
            "Floor plans with dimensions and room labels",
            "Elevations (if exterior changes are involved)",
          ],
        },
      ],
      REQUIRED_DOCS
    );
    expect(r.agreementPairs).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// computeVerdictSeverityConsistency / impliedVerdictFromSeverities
// ---------------------------------------------------------------------------

describe("impliedVerdictFromSeverities", () => {
  it("CRITICAL implies LIKELY_REJECT regardless of other severities present", () => {
    expect(
      impliedVerdictFromSeverities([{ severity: "MINOR" }, { severity: "MAJOR" }, { severity: "CRITICAL" }])
    ).toBe("LIKELY_REJECT");
  });

  it("MAJOR with no CRITICAL implies CONDITIONAL", () => {
    expect(impliedVerdictFromSeverities([{ severity: "MINOR" }, { severity: "MAJOR" }])).toBe("CONDITIONAL");
  });

  it("no MAJOR/CRITICAL implies LIKELY_APPROVE", () => {
    expect(impliedVerdictFromSeverities([{ severity: "MINOR" }])).toBe("LIKELY_APPROVE");
    expect(impliedVerdictFromSeverities([])).toBe("LIKELY_APPROVE");
  });
});

describe("computeVerdictSeverityConsistency", () => {
  it("flags a CRITICAL issue paired with a non-LIKELY_REJECT verdict as inconsistent, with correct repeat-index identification", () => {
    const r = computeVerdictSeverityConsistency([
      { repeatIndex: 0, verdict: "CONDITIONAL", issues: [{ severity: "CRITICAL" }] },
    ]);
    expect(r.total).toBe(1);
    expect(r.consistentCount).toBe(0);
    expect(r.consistentRate).toBe(0);
    expect(r.failures).toEqual([{ repeatIndex: 0, verdict: "CONDITIONAL", impliedVerdict: "LIKELY_REJECT" }]);
  });

  it("scores matching severity/verdict as consistent", () => {
    const r = computeVerdictSeverityConsistency([
      { repeatIndex: 0, verdict: "CONDITIONAL", issues: [{ severity: "MAJOR" }] },
    ]);
    expect(r.consistentCount).toBe(1);
    expect(r.consistentRate).toBe(1);
    expect(r.failures).toEqual([]);
  });

  it("scores no issues + LIKELY_APPROVE as consistent", () => {
    const r = computeVerdictSeverityConsistency([{ repeatIndex: 0, verdict: "LIKELY_APPROVE", issues: [] }]);
    expect(r.consistentCount).toBe(1);
    expect(r.consistentRate).toBe(1);
  });

  it("returns null consistentRate for zero valid repeats", () => {
    const r = computeVerdictSeverityConsistency([]);
    expect(r.total).toBe(0);
    expect(r.consistentRate).toBeNull();
    expect(r.failures).toEqual([]);
  });

  it("identifies the correct repeat index for each of several offending repeats", () => {
    const r = computeVerdictSeverityConsistency([
      { repeatIndex: 0, verdict: "LIKELY_APPROVE", issues: [] },
      { repeatIndex: 1, verdict: "LIKELY_APPROVE", issues: [{ severity: "MAJOR" }] },
      { repeatIndex: 2, verdict: "LIKELY_REJECT", issues: [{ severity: "CRITICAL" }] },
      { repeatIndex: 3, verdict: "CONDITIONAL", issues: [{ severity: "CRITICAL" }] },
    ]);
    expect(r.total).toBe(4);
    expect(r.consistentCount).toBe(2);
    expect(r.failures).toEqual([
      { repeatIndex: 1, verdict: "LIKELY_APPROVE", impliedVerdict: "CONDITIONAL" },
      { repeatIndex: 3, verdict: "CONDITIONAL", impliedVerdict: "LIKELY_REJECT" },
    ]);
  });
});

// ---------------------------------------------------------------------------
// aggregatePairwiseAgreement / aggregateVerdictSeverityConsistency
// ---------------------------------------------------------------------------

describe("aggregatePairwiseAgreement", () => {
  it("micro-aggregates pairs/agreementPairs across cases rather than averaging rates", () => {
    const caseA = computeVerdictPairwiseConsistency([{ verdict: "CONDITIONAL" }, { verdict: "CONDITIONAL" }]); // 1 pair, 1 agree
    const caseB = computeVerdictPairwiseConsistency([
      { verdict: "LIKELY_APPROVE" },
      { verdict: "LIKELY_REJECT" },
    ]); // 1 pair, 0 agree
    const agg = aggregatePairwiseAgreement([caseA, caseB]);
    expect(agg.pairs).toBe(2);
    expect(agg.agreementPairs).toBe(1);
    expect(agg.agreementRate).toBe(0.5);
    expect(agg.insufficientData).toBe(false);
  });

  it("excludes insufficient-data cases (0 pairs) rather than defaulting them into the aggregate", () => {
    const insufficient = computeVerdictPairwiseConsistency([{ verdict: "CONDITIONAL" }]);
    const sufficient = computeVerdictPairwiseConsistency([
      { verdict: "CONDITIONAL" },
      { verdict: "CONDITIONAL" },
    ]);
    const agg = aggregatePairwiseAgreement([insufficient, sufficient]);
    expect(agg.pairs).toBe(1);
    expect(agg.agreementRate).toBe(1);
  });

  it("returns insufficientData with a null rate when no case had any pairs", () => {
    const agg = aggregatePairwiseAgreement([
      computeVerdictPairwiseConsistency([{ verdict: "CONDITIONAL" }]),
    ]);
    expect(agg.insufficientData).toBe(true);
    expect(agg.agreementRate).toBeNull();
  });
});

describe("aggregateVerdictSeverityConsistency", () => {
  it("sums total/consistentCount across cases", () => {
    const caseA = computeVerdictSeverityConsistency([
      { repeatIndex: 0, verdict: "LIKELY_APPROVE", issues: [] },
    ]);
    const caseB = computeVerdictSeverityConsistency([
      { repeatIndex: 0, verdict: "LIKELY_APPROVE", issues: [{ severity: "CRITICAL" }] },
    ]);
    const agg = aggregateVerdictSeverityConsistency([caseA, caseB]);
    expect(agg.total).toBe(2);
    expect(agg.consistentCount).toBe(1);
    expect(agg.consistentRate).toBe(0.5);
  });

  it("returns null consistentRate when no case had any valid repeats", () => {
    const agg = aggregateVerdictSeverityConsistency([computeVerdictSeverityConsistency([])]);
    expect(agg.total).toBe(0);
    expect(agg.consistentRate).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Evidence grounding metrics (Commit 3)
// ---------------------------------------------------------------------------

function evidenceIssue(overrides: Partial<DeltaIssue> = {}, evidenceRefs: string[] = ["scope:scopeOfWork"]) {
  return { ...issue(overrides), evidenceRefs };
}

describe("computeEvidenceCoverage", () => {
  it("computes coverage across a mix of issues with and without evidenceRefs", () => {
    const r = computeEvidenceCoverage([
      { evidenceRefs: ["a"] },
      { evidenceRefs: [] },
      { evidenceRefs: ["b", "c"] },
    ]);
    expect(r.totalIssues).toBe(3);
    expect(r.issuesWithEvidence).toBe(2);
    expect(r.coverageRate).toBeCloseTo(2 / 3);
  });

  it("returns null coverageRate (not NaN or a default of 0/1) for zero issues", () => {
    const r = computeEvidenceCoverage([]);
    expect(r.totalIssues).toBe(0);
    expect(r.issuesWithEvidence).toBe(0);
    expect(r.coverageRate).toBeNull();
  });

  it("scores 100% when every issue carries evidence — the expected post-Commit-1 invariant for a successful runReview() result", () => {
    const r = computeEvidenceCoverage([{ evidenceRefs: ["a"] }, { evidenceRefs: ["b"] }]);
    expect(r.coverageRate).toBe(1);
  });
});

describe("aggregateEvidenceCoverage", () => {
  it("micro-aggregates counts across cases rather than averaging rates", () => {
    const a = computeEvidenceCoverage([{ evidenceRefs: ["x"] }, { evidenceRefs: [] }]); // 1/2
    const b = computeEvidenceCoverage([{ evidenceRefs: ["y"] }]); // 1/1
    const agg = aggregateEvidenceCoverage([a, b]);
    expect(agg.totalIssues).toBe(3);
    expect(agg.issuesWithEvidence).toBe(2);
    expect(agg.coverageRate).toBeCloseTo(2 / 3);
  });

  it("returns null coverageRate for an empty result list", () => {
    const agg = aggregateEvidenceCoverage([]);
    expect(agg.coverageRate).toBeNull();
  });
});

describe("computeEvidenceRefsPerIssue", () => {
  it("computes mean/min/max evidenceRefs count per issue", () => {
    const r = computeEvidenceRefsPerIssue([
      { evidenceRefs: ["a"] },
      { evidenceRefs: ["a", "b", "c"] },
      { evidenceRefs: ["a", "b"] },
    ]);
    expect(r.issueCount).toBe(3);
    expect(r.meanRefsPerIssue).toBeCloseTo(2);
    expect(r.minRefsPerIssue).toBe(1);
    expect(r.maxRefsPerIssue).toBe(3);
  });

  it("returns nulls (not NaN) for zero issues", () => {
    const r = computeEvidenceRefsPerIssue([]);
    expect(r.issueCount).toBe(0);
    expect(r.meanRefsPerIssue).toBeNull();
    expect(r.minRefsPerIssue).toBeNull();
    expect(r.maxRefsPerIssue).toBeNull();
  });
});

describe("aggregateEvidenceRefsPerIssue", () => {
  it("recombines per-case stats into a true weighted mean, not a mean-of-means", () => {
    const a = computeEvidenceRefsPerIssue([{ evidenceRefs: ["a"] }]); // mean 1 over 1 issue
    const b = computeEvidenceRefsPerIssue([
      { evidenceRefs: ["a", "b", "c"] },
      { evidenceRefs: ["a", "b", "c"] },
      { evidenceRefs: ["a", "b", "c"] },
    ]); // mean 3 over 3 issues
    const agg = aggregateEvidenceRefsPerIssue([a, b]);
    // weighted mean = (1*1 + 3*3) / 4 = 2.5 — a naive mean-of-means would give (1+3)/2 = 2
    expect(agg.issueCount).toBe(4);
    expect(agg.meanRefsPerIssue).toBeCloseTo(2.5);
    expect(agg.minRefsPerIssue).toBe(1);
    expect(agg.maxRefsPerIssue).toBe(3);
  });

  it("returns nulls when every input has zero issues", () => {
    const agg = aggregateEvidenceRefsPerIssue([computeEvidenceRefsPerIssue([])]);
    expect(agg.issueCount).toBe(0);
    expect(agg.meanRefsPerIssue).toBeNull();
  });
});

describe("jaccardSimilarity", () => {
  it("scores identical sets as 1", () => {
    expect(jaccardSimilarity(["a", "b"], ["a", "b"])).toBe(1);
  });

  it("is order-independent", () => {
    expect(jaccardSimilarity(["a", "b", "c"], ["c", "a", "b"])).toBe(1);
  });

  it("dedupes duplicate refs within a single set before comparing", () => {
    expect(jaccardSimilarity(["a", "a", "b"], ["a", "b"])).toBe(1);
  });

  it("computes a correct proportional score for partial overlap (2 shared of 4 total)", () => {
    expect(jaccardSimilarity(["a", "b", "c"], ["b", "c", "d"])).toBeCloseTo(0.5);
  });

  it("scores fully disjoint sets as 0", () => {
    expect(jaccardSimilarity(["a", "b"], ["c", "d"])).toBe(0);
  });

  it("scores both-empty as 1 (trivial agreement), matching missingDocSetConsistency's empty-vs-empty convention above", () => {
    expect(jaccardSimilarity([], [])).toBe(1);
  });
});

describe("computeEvidenceConsistency", () => {
  it("flags insufficient data with fewer than 2 repeats", () => {
    const r = computeEvidenceConsistency([{ issues: [evidenceIssue()] }]);
    expect(r.matchedPairs).toBe(0);
    expect(r.meanJaccardSimilarity).toBeNull();
  });

  it("scores identical evidence sets across two matched repeats as 1", () => {
    const a = { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] };
    const b = { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] };
    const r = computeEvidenceConsistency([a, b]);
    expect(r.matchedPairs).toBe(1);
    expect(r.meanJaccardSimilarity).toBe(1);
  });

  it("is order-independent — the same refs in a different order still score 1", () => {
    const a = { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] };
    const b = { issues: [evidenceIssue({}, ["ref-2", "ref-1"])] };
    const r = computeEvidenceConsistency([a, b]);
    expect(r.meanJaccardSimilarity).toBe(1);
  });

  it("computes a correct proportional Jaccard score for partially overlapping evidence", () => {
    // {ref-1,ref-2,ref-3} vs {ref-2,ref-3,ref-4} -> intersection 2, union 4 -> 0.5
    const a = { issues: [evidenceIssue({}, ["ref-1", "ref-2", "ref-3"])] };
    const b = { issues: [evidenceIssue({}, ["ref-2", "ref-3", "ref-4"])] };
    const r = computeEvidenceConsistency([a, b]);
    expect(r.matchedPairs).toBe(1);
    expect(r.meanJaccardSimilarity).toBeCloseTo(0.5);
  });

  it("scores completely disjoint evidence sets as 0", () => {
    const a = { issues: [evidenceIssue({}, ["ref-1"])] };
    const b = { issues: [evidenceIssue({}, ["ref-2"])] };
    const r = computeEvidenceConsistency([a, b]);
    expect(r.meanJaccardSimilarity).toBe(0);
  });

  it("dedupes duplicate refs within one issue's evidenceRefs without changing the score", () => {
    const a = { issues: [evidenceIssue({}, ["ref-1", "ref-1", "ref-2"])] };
    const b = { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] };
    const r = computeEvidenceConsistency([a, b]);
    expect(r.meanJaccardSimilarity).toBe(1);
  });

  it("only compares matched issue-pairs — an unmatched issue is never compared against an unrelated issue", () => {
    // `a` has one Structural issue; `b` has that SAME Structural issue plus
    // an unrelated Energy Compliance issue with deliberately disjoint
    // evidence. If the implementation ever fell back to a cross product,
    // the unrelated pair's disjoint evidence would pull the mean below 1.
    const structural = evidenceIssue(
      {
        category: "Structural",
        description: "No structural calculations provided for load-bearing elements affecting the addition.",
      },
      ["ref-shared"]
    );
    const energy = evidenceIssue(
      {
        category: "Energy Compliance",
        description: "Title 24 forms not referenced anywhere in the submittal package for this remodel.",
      },
      ["ref-unrelated"]
    );
    const a = { issues: [structural] };
    const b = { issues: [structural, energy] };
    const r = computeEvidenceConsistency([a, b]);
    expect(r.matchedPairs).toBe(1);
    expect(r.meanJaccardSimilarity).toBe(1);
  });

  it("aggregates across 3+ repeats as the mean of every matched pair from every repeat-pair", () => {
    const a = { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] };
    const b = { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] }; // agrees with a -> 1
    const c = { issues: [evidenceIssue({}, ["ref-3"])] }; // disjoint from a and b -> 0, 0
    const r = computeEvidenceConsistency([a, b, c]);
    // 3 repeat-pairs, 1 matched issue-pair each (all 3 repeats share the same
    // category/description) -> 3 matched pairs total; scores (a,b)=1, (a,c)=0, (b,c)=0
    expect(r.matchedPairs).toBe(3);
    expect(r.meanJaccardSimilarity).toBeCloseTo(1 / 3);
  });

  it("returns null when repeats have no issues to match", () => {
    const r = computeEvidenceConsistency([{ issues: [] }, { issues: [] }]);
    expect(r.matchedPairs).toBe(0);
    expect(r.meanJaccardSimilarity).toBeNull();
  });
});

describe("isGroundingValidationFailure", () => {
  it("matches every evidenceRefs-specific validateEvidenceRefs() error message (lib/ai/reviewer.ts)", () => {
    expect(
      isGroundingValidationFailure("Review parsing failed: issue evidenceRefs is missing or not an array")
    ).toBe(true);
    expect(isGroundingValidationFailure("Review parsing failed: issue evidenceRefs is empty")).toBe(true);
    expect(
      isGroundingValidationFailure("Review parsing failed: issue evidenceRefs contains a non-string entry")
    ).toBe(true);
    expect(
      isGroundingValidationFailure(
        "Review parsing failed: issue evidenceRefs contains unknown evidence id(s): scope:bogus"
      )
    ).toBe(true);
    expect(
      isGroundingValidationFailure("Review parsing failed: issue evidenceRefs is empty after normalization")
    ).toBe(true);
  });

  it("does not match other validateAndNormalize() failure messages", () => {
    expect(isGroundingValidationFailure('Review parsing failed: invalid verdict "BOGUS"')).toBe(false);
    expect(isGroundingValidationFailure("Review parsing failed: missing or empty summary")).toBe(false);
    expect(isGroundingValidationFailure("Review parsing failed: response is not an object")).toBe(false);
    expect(isGroundingValidationFailure("Review parsing failed: unexpected content block type")).toBe(false);
  });
});

describe("computeGroundingValidationFailureRate", () => {
  it("counts only failed repeats whose error is grounding-specific, as a fraction of ALL repeats", () => {
    const r = computeGroundingValidationFailureRate([
      { validationSucceeded: true },
      { validationSucceeded: false, error: "Review parsing failed: issue evidenceRefs is empty" },
      { validationSucceeded: false, error: 'Review parsing failed: invalid verdict "BOGUS"' },
      { validationSucceeded: true },
    ]);
    expect(r.total).toBe(4);
    expect(r.groundingFailureCount).toBe(1);
    expect(r.groundingValidationFailureRate).toBe(0.25);
  });

  it("returns null (not NaN) for zero repeats", () => {
    const r = computeGroundingValidationFailureRate([]);
    expect(r.total).toBe(0);
    expect(r.groundingValidationFailureRate).toBeNull();
  });
});

describe("aggregateGroundingValidationFailureRate", () => {
  it("sums total/groundingFailureCount across cases", () => {
    const a = computeGroundingValidationFailureRate([
      { validationSucceeded: false, error: "Review parsing failed: issue evidenceRefs is empty" },
      { validationSucceeded: true },
    ]);
    const b = computeGroundingValidationFailureRate([{ validationSucceeded: true }]);
    const agg = aggregateGroundingValidationFailureRate([a, b]);
    expect(agg.total).toBe(3);
    expect(agg.groundingFailureCount).toBe(1);
    expect(agg.groundingValidationFailureRate).toBeCloseTo(1 / 3);
  });

  it("returns null when no case had any repeats", () => {
    const agg = aggregateGroundingValidationFailureRate([computeGroundingValidationFailureRate([])]);
    expect(agg.total).toBe(0);
    expect(agg.groundingValidationFailureRate).toBeNull();
  });
});
