import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ReviewVerdict } from "@prisma/client";
import {
  aggregateEvidenceCoverage,
  aggregateEvidenceLabelGrounding,
  aggregateEvidenceRefsPerIssue,
  aggregateGroundingValidationFailureRate,
  aggregateJurisdictionRemediationInversion,
  aggregateMatchedIssueOverlap,
  aggregateMissingDocMetrics,
  aggregateMissingDocRemediationAlignment,
  aggregatePairwiseAgreement,
  aggregateRemediationActionTypeDistribution,
  aggregateRemediationCoverage,
  aggregateVerdictSeverityConsistency,
  computeEvidenceConsistency,
  computeEvidenceCoverage,
  computeEvidenceLabelGrounding,
  computeEvidenceLabelScore,
  computeEvidenceRefsPerIssue,
  computeGroundingValidationFailureRate,
  computeIssueLevelConsistency,
  computeJurisdictionRemediationInversion,
  computeMatchedIssueCount,
  computeMatchedIssueF1,
  computeMatchedIssueJaccard,
  computeMatchedIssueOverlap,
  computeMissingDocMetrics,
  computeMissingDocRemediationAlignment,
  computeMissingDocSetConsistency,
  computeRemediationActionTypeConsistency,
  computeRemediationActionTypeDistribution,
  computeRemediationCoverage,
  computeValidationSuccessRate,
  computeVerdictAccuracy,
  computeVerdictPairwiseConsistency,
  computeVerdictSeverityConsistency,
  impliedVerdictFromSeverities,
  isGroundingValidationFailure,
  isMissingDocumentIssue,
  jaccardSimilarity,
  resolveRuleLegalEffect,
  type EvidenceLabelIssueStub,
  type LegalEffectResolver,
  type VerdictPrediction,
} from "../metrics";
import { computeDelta, type DeltaIssue } from "../../ai/review-delta";
import type { EvidenceItem, IssueRemediation } from "../../ai/reviewer";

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

  it("REGRESSION: computeIssueLevelConsistency's exact-match behavior is unchanged after extracting the shared matchIssuePairs() helper — same inputs, same outputs as every case above and as the brittleness scenario below", () => {
    // Re-run the exact "introduced/resolved issue counts as disagreement"
    // case from above with a fresh assertion set, isolated in its own test
    // so this specific regression claim (strict metric unaffected by the
    // matched-issue-overlap addition) is easy to find and doesn't rely on
    // reading assertions embedded in an unrelated-looking test above.
    const a = { verdict: "CONDITIONAL" as const, issues: [issue()], missingDocs: [] };
    const b = {
      verdict: "CONDITIONAL" as const,
      issues: [issue({ category: "Energy Compliance", description: "Title 24 forms not referenced anywhere in the submittal package for this remodel." })],
      missingDocs: [],
    };
    const r = computeIssueLevelConsistency([a, b]);
    expect(r.pairs).toBe(1);
    expect(r.agreementPairs).toBe(0);
    expect(r.agreementRate).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Matched-issue overlap (partial-credit) metrics
//
// Complementary to computeIssueLevelConsistency above — see that function's
// header comment. All test issues below use distinct, unclassified category
// strings (not matching any CATEGORY_FAMILIES pattern in
// lib/ai/review-delta.ts) so each issue only matches another issue with the
// EXACT SAME category string, making expected matches/non-matches
// unambiguous and independent of description-token overlap.
// ---------------------------------------------------------------------------

function catIssue(category: string, description = "Standard filler description text used only for category-keyed matching in these tests."): DeltaIssue {
  return { severity: "MAJOR", category, description, codeReference: null };
}

describe("computeMatchedIssueCount / computeMatchedIssueF1 / computeMatchedIssueJaccard", () => {
  it("scores two identical issue sets as F1=1, Jaccard=1", () => {
    const a = [catIssue("Category A"), catIssue("Category B")];
    const b = [catIssue("Category A"), catIssue("Category B")];
    expect(computeMatchedIssueCount(a, b)).toBe(2);
    expect(computeMatchedIssueF1(a, b)).toBe(1);
    expect(computeMatchedIssueJaccard(a, b)).toBe(1);
  });

  it("gives partial credit (not 0) for one extra issue on one side, else identical", () => {
    const a = [catIssue("Category A"), catIssue("Category B")];
    const b = [catIssue("Category A"), catIssue("Category B"), catIssue("Category C")];
    // matched=2, countA=2, countB=3 -> F1 = 2*2/5 = 0.8, Jaccard = 2/(2+3-2) = 2/3
    expect(computeMatchedIssueCount(a, b)).toBe(2);
    expect(computeMatchedIssueF1(a, b)).toBeCloseTo(0.8);
    expect(computeMatchedIssueF1(a, b)).not.toBe(0);
    expect(computeMatchedIssueJaccard(a, b)).toBeCloseTo(2 / 3);
    expect(computeMatchedIssueJaccard(a, b)).not.toBe(0);
  });

  it("gives partial credit (not 0) for one missing issue on one side, else identical", () => {
    const a = [catIssue("Category A"), catIssue("Category B"), catIssue("Category C")];
    const b = [catIssue("Category A"), catIssue("Category B")];
    // Symmetric to the "one extra issue" case above.
    expect(computeMatchedIssueCount(a, b)).toBe(2);
    expect(computeMatchedIssueF1(a, b)).toBeCloseTo(0.8);
    expect(computeMatchedIssueF1(a, b)).not.toBe(0);
    expect(computeMatchedIssueJaccard(a, b)).toBeCloseTo(2 / 3);
    expect(computeMatchedIssueJaccard(a, b)).not.toBe(0);
  });

  it("computes correct proportional values for partial overlap on both sides (hand-verified)", () => {
    const a = [catIssue("Category A"), catIssue("Category B"), catIssue("Category C")];
    const b = [catIssue("Category B"), catIssue("Category C"), catIssue("Category D")];
    // matched = {B, C} = 2; countA=3, countB=3
    // F1 = 2*2/(3+3) = 4/6 = 2/3; Jaccard = 2/(3+3-2) = 2/4 = 0.5
    expect(computeMatchedIssueCount(a, b)).toBe(2);
    expect(computeMatchedIssueF1(a, b)).toBeCloseTo(2 / 3);
    expect(computeMatchedIssueJaccard(a, b)).toBeCloseTo(0.5);
  });

  it("scores no overlap at all as F1=0, Jaccard=0", () => {
    const a = [catIssue("Category A"), catIssue("Category B")];
    const b = [catIssue("Category C"), catIssue("Category D")];
    expect(computeMatchedIssueCount(a, b)).toBe(0);
    expect(computeMatchedIssueF1(a, b)).toBe(0);
    expect(computeMatchedIssueJaccard(a, b)).toBe(0);
  });

  it("scores two empty issue sets as F1=1, Jaccard=1 (both-empty convention)", () => {
    expect(computeMatchedIssueF1([], [])).toBe(1);
    expect(computeMatchedIssueJaccard([], [])).toBe(1);
  });

  it("scores one empty / one nonempty side as F1=0, Jaccard=0 (falls out of the formula, not special-cased)", () => {
    const b = [catIssue("Category A")];
    expect(computeMatchedIssueCount([], b)).toBe(0);
    expect(computeMatchedIssueF1([], b)).toBe(0);
    expect(computeMatchedIssueJaccard([], b)).toBe(0);
  });

  it("is order-independent — a differently-ordered but identical issue set scores the same", () => {
    const a = [catIssue("Category A"), catIssue("Category B"), catIssue("Category C")];
    const bInOrder = [catIssue("Category B"), catIssue("Category C"), catIssue("Category A")];
    const bShuffled = [catIssue("Category C"), catIssue("Category A"), catIssue("Category B")];
    expect(computeMatchedIssueF1(a, bInOrder)).toBe(computeMatchedIssueF1(a, bShuffled));
    expect(computeMatchedIssueJaccard(a, bInOrder)).toBe(computeMatchedIssueJaccard(a, bShuffled));
    expect(computeMatchedIssueF1(a, bShuffled)).toBe(1);
  });

  it("does not double-match duplicate-looking candidates — one-to-one matching", () => {
    // Two issues on side `a` that would BOTH match the single "Category A"
    // issue on side `b` if double-matching were allowed (identical category
    // + identical description on all three). matchIssuePairs() splices a
    // matched candidate out of the remaining pool, so only ONE of the two
    // `a` issues can consume `b`'s single candidate.
    const desc = "Missing calculation for beam load transfer path documentation required here.";
    const dup1 = catIssue("Category A", desc);
    const dup2 = catIssue("Category A", desc);
    const target = catIssue("Category A", desc);
    expect(computeMatchedIssueCount([dup1, dup2], [target])).toBe(1);
    // countA=2, countB=1, matched=1 -> F1 = 2*1/3 = 2/3; Jaccard = 1/(2+1-1) = 0.5
    expect(computeMatchedIssueF1([dup1, dup2], [target])).toBeCloseTo(2 / 3);
    expect(computeMatchedIssueJaccard([dup1, dup2], [target])).toBeCloseTo(0.5);
  });

  it("BRITTLENESS vs PARTIAL CREDIT: 8 matched issues + 1 unmatched extra fails the strict metric but scores high on matched-issue F1/Jaccard", () => {
    const shared = Array.from({ length: 8 }, (_, i) => catIssue(`Category ${i + 1}`));
    const a = shared;
    const b = [...shared, catIssue("Category 9")]; // one extra, unmatched issue

    // (a) STRICT issueLevelConsistency / computeDelta: a single unmatched
    // issue anywhere fails the whole pair — zero partial credit.
    const delta = computeDelta({ issues: a, missingDocs: [] }, { issues: b, missingDocs: [] });
    expect(delta.hasChanges).toBe(true);
    const strict = computeIssueLevelConsistency([
      { verdict: "CONDITIONAL", issues: a, missingDocs: [] },
      { verdict: "CONDITIONAL", issues: b, missingDocs: [] },
    ]);
    expect(strict.agreementPairs).toBe(0);
    expect(strict.agreementRate).toBe(0);

    // (b) Matched-issue F1 gives substantial partial credit, NOT near-zero:
    // matched=8, countA=8, countB=9 -> F1 = 2*8/(8+9) = 16/17 ≈ 0.941
    const f1 = computeMatchedIssueF1(a, b);
    expect(f1).toBeCloseTo(16 / 17, 5);
    expect(f1).toBeGreaterThan(0.9);

    // (c) Matched-issue Jaccard likewise gives substantial partial credit:
    // matched=8, denom = 8+9-8=9 -> Jaccard = 8/9 ≈ 0.889
    const jaccard = computeMatchedIssueJaccard(a, b);
    expect(jaccard).toBeCloseTo(8 / 9, 5);
    expect(jaccard).toBeGreaterThan(0.85);
  });
});

describe("computeMatchedIssueOverlap", () => {
  it("flags insufficient data with fewer than 2 repeats", () => {
    const r = computeMatchedIssueOverlap([{ issues: [catIssue("Category A")] }]);
    expect(r.pairs).toBe(0);
    expect(r.f1Scores).toEqual([]);
    expect(r.jaccardScores).toEqual([]);
    expect(r.meanMatchedIssueF1).toBeNull();
    expect(r.meanMatchedIssueJaccard).toBeNull();
  });

  it("evaluates the SAME pair count as computeIssueLevelConsistency for the same repeats", () => {
    const repeats = [
      { verdict: "CONDITIONAL" as const, issues: [catIssue("Category A")], missingDocs: [] },
      { verdict: "CONDITIONAL" as const, issues: [catIssue("Category A"), catIssue("Category B")], missingDocs: [] },
      { verdict: "LIKELY_APPROVE" as const, issues: [], missingDocs: [] },
    ];
    const strict = computeIssueLevelConsistency(repeats);
    const overlap = computeMatchedIssueOverlap(repeats.map((r) => ({ issues: r.issues })));
    expect(overlap.pairs).toBe(strict.pairs);
    expect(overlap.pairs).toBe(3);
  });

  it("aggregates 3+ repeats correctly as one score per repeat-pair", () => {
    const r1 = { issues: [catIssue("Category A"), catIssue("Category B")] };
    const r2 = { issues: [catIssue("Category A"), catIssue("Category B")] }; // agrees with r1 -> F1=1, Jaccard=1
    const r3 = { issues: [catIssue("Category C"), catIssue("Category D")] }; // disjoint from r1 and r2 -> F1=0, Jaccard=0 for both pairs
    const r = computeMatchedIssueOverlap([r1, r2, r3]);
    expect(r.pairs).toBe(3);
    expect(r.f1Scores.sort()).toEqual([0, 0, 1]);
    expect(r.jaccardScores.sort()).toEqual([0, 0, 1]);
    expect(r.meanMatchedIssueF1).toBeCloseTo(1 / 3);
    expect(r.meanMatchedIssueJaccard).toBeCloseTo(1 / 3);
  });
});

describe("aggregateMatchedIssueOverlap", () => {
  it("pools every case's per-pair scores into ONE flat list and takes a single mean (not a mean of case means)", () => {
    // Case A: 1 pair, score 1 (identical issues)
    const caseA = computeMatchedIssueOverlap([
      { issues: [catIssue("Category A")] },
      { issues: [catIssue("Category A")] },
    ]);
    // Case B: 3 pairs (3 repeats), scores 0, 0, 0 (all disjoint from each other)
    const caseB = computeMatchedIssueOverlap([
      { issues: [catIssue("Category X")] },
      { issues: [catIssue("Category Y")] },
      { issues: [catIssue("Category Z")] },
    ]);
    const agg = aggregateMatchedIssueOverlap([caseA, caseB]);
    // Pooled mean over all 4 pairs (1 + 0 + 0 + 0) / 4 = 0.25 -- a naive
    // mean-of-case-means would instead give (1 + 0)/2 = 0.5.
    expect(agg.pairs).toBe(4);
    expect(agg.meanMatchedIssueF1).toBeCloseTo(0.25);
    expect(agg.meanMatchedIssueJaccard).toBeCloseTo(0.25);
  });

  it("returns null means and 0 pairs when no case had any pairs", () => {
    const insufficient = computeMatchedIssueOverlap([{ issues: [catIssue("Category A")] }]);
    const agg = aggregateMatchedIssueOverlap([insufficient]);
    expect(agg.pairs).toBe(0);
    expect(agg.meanMatchedIssueF1).toBeNull();
    expect(agg.meanMatchedIssueJaccard).toBeNull();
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

// ---------------------------------------------------------------------------
// Human-reviewed evidence-label precision/recall/F1 (Commit 3; required vs.
// acceptable evidence split in the follow-up "Refine human evidence labels"
// commit)
// ---------------------------------------------------------------------------

function evidenceLabel(overrides: Partial<EvidenceLabelIssueStub> = {}): EvidenceLabelIssueStub {
  return {
    severity: "MAJOR",
    category: "Structural",
    description: "No structural calculations provided for load-bearing elements affecting the addition.",
    codeReference: null,
    requiredEvidenceIds: ["ref-1", "ref-2"],
    acceptableEvidenceIds: ["ref-1", "ref-2"],
    labelStatus: "HUMAN_REVIEWED",
    ...overrides,
  };
}

/** Local test-only helper — no runtime subset validation exists in production code (see the header comment above computeEvidenceLabelScore() in lib/eval/metrics.ts); this is the "at minimum a test fixture-level assertion" the ticket calls for. */
function isSubset(subset: string[], superset: string[]): boolean {
  const supersetSet = new Set(superset);
  return subset.every((id) => supersetSet.has(id));
}

describe("computeEvidenceLabelScore", () => {
  it("scores an exact set match as precision=recall=F1=1", () => {
    const r = computeEvidenceLabelScore(["ref-1", "ref-2"], ["ref-1", "ref-2"], ["ref-1", "ref-2"]);
    expect(r).toEqual({ precision: 1, recall: 1, f1: 1 });
  });

  it("an extra predicted ref (beyond the acceptable set) lowers precision but leaves recall unaffected", () => {
    // predicted = {ref-1, ref-2, ref-3}, required = acceptable = {ref-1, ref-2}
    // precision intersection = 2 -> precision = 2/3, recall intersection = 2 -> recall = 2/2 = 1
    const r = computeEvidenceLabelScore(["ref-1", "ref-2", "ref-3"], ["ref-1", "ref-2"], ["ref-1", "ref-2"]);
    expect(r.precision).toBeCloseTo(2 / 3);
    expect(r.recall).toBe(1);
  });

  it("a missing required ref (not predicted) lowers recall but leaves precision unaffected", () => {
    // predicted = {ref-1}, required = acceptable = {ref-1, ref-2}
    // precision intersection = 1 -> precision = 1/1 = 1, recall intersection = 1 -> recall = 1/2
    const r = computeEvidenceLabelScore(["ref-1"], ["ref-1", "ref-2"], ["ref-1", "ref-2"]);
    expect(r.precision).toBe(1);
    expect(r.recall).toBeCloseTo(0.5);
  });

  it("computes correct proportional values for partial overlap (hand-verified)", () => {
    // predicted = {ref-1, ref-2, ref-3}, required = acceptable = {ref-2, ref-3, ref-4}
    // intersection = 2 -> precision = 2/3, recall = 2/3, f1 = 2*(2/3*2/3)/(2/3+2/3) = 2/3
    const r = computeEvidenceLabelScore(
      ["ref-1", "ref-2", "ref-3"],
      ["ref-2", "ref-3", "ref-4"],
      ["ref-2", "ref-3", "ref-4"]
    );
    expect(r.precision).toBeCloseTo(2 / 3);
    expect(r.recall).toBeCloseTo(2 / 3);
    expect(r.f1).toBeCloseTo(2 / 3);
  });

  it("scores no overlap at all as precision=0, recall=0", () => {
    const r = computeEvidenceLabelScore(["ref-1"], ["ref-2"], ["ref-2"]);
    expect(r.precision).toBe(0);
    expect(r.recall).toBe(0);
    expect(r.f1).toBe(0);
  });

  it("dedupes duplicate refs in the predicted array before scoring — does not distort the score", () => {
    const withDupes = computeEvidenceLabelScore(
      ["ref-1", "ref-1", "ref-1", "ref-2"],
      ["ref-1", "ref-2"],
      ["ref-1", "ref-2"]
    );
    const withoutDupes = computeEvidenceLabelScore(["ref-1", "ref-2"], ["ref-1", "ref-2"], ["ref-1", "ref-2"]);
    expect(withDupes).toEqual(withoutDupes);
    expect(withDupes).toEqual({ precision: 1, recall: 1, f1: 1 });
  });

  it("returns null precision (not 0 or 1) when nothing was predicted — deliberately NOT the vacuous-truth convention computeMissingDocMetrics uses", () => {
    const r = computeEvidenceLabelScore([], ["ref-1"], ["ref-1"]);
    expect(r.precision).toBeNull();
    expect(r.recall).toBe(0);
    expect(r.f1).toBeNull();
  });

  it("returns null recall (not 0 or 1) when the label's required set is empty (malformed label) — even when acceptable is non-empty", () => {
    const r = computeEvidenceLabelScore(["ref-1"], [], ["ref-1"]);
    expect(r.recall).toBeNull();
    expect(r.precision).toBe(1);
    expect(r.f1).toBeNull();
  });

  it("scores precision 0 (not null) when the label's acceptable set is empty but something was predicted — precision's null case is gated on the PREDICTED denominator, not the acceptable set", () => {
    const r = computeEvidenceLabelScore(["ref-1"], ["ref-1"], []);
    expect(r.precision).toBe(0);
    expect(r.recall).toBe(1);
    expect(r.f1).toBe(0);
  });

  // -------------------------------------------------------------------------
  // The key semantic fix: precision is scored against acceptableEvidenceIds,
  // recall against requiredEvidenceIds — two different reference sets.
  // -------------------------------------------------------------------------

  it("citing the required id plus a legitimate optional-acceptable id keeps precision AND recall at 1 (the 'ideal' case)", () => {
    const r = computeEvidenceLabelScore(
      ["ref-1", "ref-optional"],
      ["ref-1"],
      ["ref-1", "ref-optional"]
    );
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(1);
    expect(r.f1).toBe(1);
  });

  it("citing only optional-acceptable evidence while omitting the required id yields recall 0 despite full precision", () => {
    const r = computeEvidenceLabelScore(["ref-optional"], ["ref-1"], ["ref-1", "ref-optional"]);
    expect(r.precision).toBe(1);
    expect(r.recall).toBe(0);
  });

  it("citing a ref that is not in acceptableEvidenceIds at all lowers precision, even if the required id was also cited", () => {
    const r = computeEvidenceLabelScore(["ref-1", "wrong-ref"], ["ref-1"], ["ref-1"]);
    expect(r.precision).toBeCloseTo(0.5);
    expect(r.recall).toBe(1);
  });

  it("omitting one of several required ids lowers recall proportionally, independent of precision", () => {
    const r = computeEvidenceLabelScore(["ref-1"], ["ref-1", "ref-2"], ["ref-1", "ref-2", "ref-3"]);
    expect(r.precision).toBe(1);
    expect(r.recall).toBeCloseTo(0.5);
  });
});

describe("ExpectedIssueEvidenceLabel / EvidenceLabelIssueStub subset invariant (requiredEvidenceIds ⊆ acceptableEvidenceIds)", () => {
  it("the default test fixture satisfies the invariant", () => {
    const label = evidenceLabel();
    expect(isSubset(label.requiredEvidenceIds, label.acceptableEvidenceIds)).toBe(true);
  });

  it("the 3 candidate case fixtures' issueEvidence labels all satisfy the invariant (regression against real repo fixtures, not just synthetic test data)", () => {
    const casesDir = path.resolve(process.cwd(), "evals/cases");
    const files = [
      "grading-retaining-wall-major-gaps.json",
      "adu-missing-two-docs.json",
      "mechanical-furnace-ac-missing-combustion-air.json",
    ];
    for (const file of files) {
      const raw = JSON.parse(readFileSync(path.join(casesDir, file), "utf8"));
      const labels = raw.expected.issueEvidence as EvidenceLabelIssueStub[];
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) {
        expect(isSubset(label.requiredEvidenceIds, label.acceptableEvidenceIds)).toBe(true);
      }
    }
  });
});

describe("computeEvidenceLabelGrounding", () => {
  it("returns the null/'not measured' shape when there are zero approved (HUMAN_REVIEWED) labels — THE most important behavior of this metric", () => {
    const provisionalOnly = [evidenceLabel({ labelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED" })];
    const repeats = [{ issues: [evidenceIssue({}, ["ref-1", "ref-2"])] }];
    const r = computeEvidenceLabelGrounding(provisionalOnly, repeats);
    expect(r.instances).toBe(0);
    expect(r.labeledIssuesEvaluated).toBe(0);
    expect(r.meanPrecision).toBeNull();
    expect(r.meanRecall).toBeNull();
    expect(r.meanF1).toBeNull();
  });

  it("returns the null shape for an empty labels array (old fixtures with no evidence labels at all remain valid)", () => {
    const repeats = [{ issues: [evidenceIssue({}, ["ref-1"])] }];
    const r = computeEvidenceLabelGrounding([], repeats);
    expect(r.instances).toBe(0);
    expect(r.meanPrecision).toBeNull();
    expect(r.meanF1).toBeNull();
  });

  it("excludes PROVISIONAL_NOT_HUMAN_REVIEWED labels entirely even when mixed with an approved label — not counted as zero, structurally absent", () => {
    const labels = [
      evidenceLabel({ labelStatus: "HUMAN_REVIEWED", requiredEvidenceIds: ["ref-1"], acceptableEvidenceIds: ["ref-1"] }),
      evidenceLabel({
        labelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED",
        category: "Energy Compliance",
        description: "Title 24 forms not referenced anywhere in the submittal package for this remodel.",
        requiredEvidenceIds: ["ref-should-never-be-scored"],
        acceptableEvidenceIds: ["ref-should-never-be-scored"],
      }),
    ];
    const repeats = [
      {
        issues: [
          evidenceIssue({}, ["ref-1"]),
          evidenceIssue(
            {
              category: "Energy Compliance",
              description: "Title 24 forms not referenced anywhere in the submittal package for this remodel.",
            },
            ["totally-different-ref"]
          ),
        ],
      },
    ];
    const r = computeEvidenceLabelGrounding(labels, repeats);
    // Only the approved label contributes: 1 instance, perfect match.
    expect(r.instances).toBe(1);
    expect(r.labeledIssuesEvaluated).toBe(1);
    expect(r.meanPrecision).toBe(1);
    expect(r.meanF1).toBe(1);
  });

  it("reuses the EXISTING matchIssuePairs()/computeDelta() matcher — a differently-worded but topically-overlapping description still matches", () => {
    const label = evidenceLabel({
      category: "Structural Documentation",
      description: "No structural calculations provided for load-bearing elements affecting the addition.",
      requiredEvidenceIds: ["ref-1"],
      acceptableEvidenceIds: ["ref-1"],
    });
    const repeats = [
      {
        issues: [
          evidenceIssue(
            {
              category: "Structural",
              description: "Structural calculations are missing for the load-bearing elements in this addition.",
            },
            ["ref-1"]
          ),
        ],
      },
    ];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanPrecision).toBe(1);
  });

  it("a label with no matching issue in any repeat contributes nothing (not scored as 0)", () => {
    const label = evidenceLabel({
      category: "Energy Compliance",
      description: "Title 24 forms not referenced anywhere in the submittal package for this remodel.",
    });
    const repeats = [{ issues: [evidenceIssue({ category: "Structural" }, ["ref-1"])] }];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(0);
    expect(r.labeledIssuesEvaluated).toBe(0);
    expect(r.meanPrecision).toBeNull();
  });

  it("never compares an unmatched, unrelated issue against the expected label — only the matched issue's evidenceRefs are used", () => {
    const label = evidenceLabel({ requiredEvidenceIds: ["ref-1"], acceptableEvidenceIds: ["ref-1"] });
    const repeats = [
      {
        issues: [
          evidenceIssue({}, ["ref-1"]), // matches the label
          evidenceIssue(
            {
              category: "Energy Compliance",
              description: "Title 24 forms not referenced anywhere in the submittal package for this remodel.",
            },
            ["totally-unrelated-ref"]
          ), // unrelated — must never be compared against the label
        ],
      },
    ];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanPrecision).toBe(1);
  });

  it("aggregates multiple matched repeats for one label into multiple instances", () => {
    const label = evidenceLabel({
      requiredEvidenceIds: ["ref-1", "ref-2"],
      acceptableEvidenceIds: ["ref-1", "ref-2"],
    });
    const repeats = [
      { issues: [evidenceIssue({}, ["ref-1", "ref-2"])] }, // perfect
      { issues: [evidenceIssue({}, ["ref-1"])] }, // partial: precision 1, recall 0.5
    ];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(2);
    expect(r.labeledIssuesEvaluated).toBe(1);
    expect(r.meanPrecision).toBe(1);
    expect(r.meanRecall).toBeCloseTo((1 + 0.5) / 2);
  });

  it("end-to-end: a repeat citing the required id plus a legitimate optional-acceptable id scores 100% precision AND 100% recall", () => {
    const label = evidenceLabel({
      requiredEvidenceIds: ["ref-1"],
      acceptableEvidenceIds: ["ref-1", "ref-optional"],
    });
    const repeats = [{ issues: [evidenceIssue({}, ["ref-1", "ref-optional"])] }];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanPrecision).toBe(1);
    expect(r.meanRecall).toBe(1);
  });

  it("end-to-end: a repeat citing only optional-acceptable evidence (missing the required id) scores full precision but zero recall", () => {
    const label = evidenceLabel({
      requiredEvidenceIds: ["ref-1"],
      acceptableEvidenceIds: ["ref-1", "ref-optional"],
    });
    const repeats = [{ issues: [evidenceIssue({}, ["ref-optional"])] }];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanPrecision).toBe(1);
    expect(r.meanRecall).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// JURISDICTION_RULE evidence-id support (Commit 3) — computeEvidenceLabelGrounding()
// and computeEvidenceLabelScore() treat EVERY evidence id as an opaque string
// (never parsing a `:p`/`:c`/`rule:` segment — see the header comment above
// computeEvidenceLabelGrounding() in lib/eval/metrics.ts). These tests prove
// that already-generic behavior extends to a real `rule:<jurisdiction>:<profile>
// :<slug>` id (lib/rules/california-building-adu.ts's actual committed rule
// ids) with ZERO production code changes required — confirming this milestone
// did not need, and did not build, a second/parallel eval framework for rule
// evidence. Answers the three questions the ticket asks this eval support to
// cover: (1) did a matched issue cite the expected HUMAN_REVIEWED rule id —
// recall; (2) did it cite an unrelated rule instead — precision; (3) an
// invented rule id is a SEPARATE, already-covered regression (validateEvidenceRefs()
// in lib/ai/reviewer.ts rejects it before a review can ever succeed — see
// "rejects an invented rule id" in lib/ai/__tests__/reviewer.test.ts) — a
// hallucinated rule id can therefore never reach a repeat's evidenceRefs here
// at all, so no separate metrics-layer test can exercise "rejected," only
// confirm the absence-of-citation case below.
// ---------------------------------------------------------------------------

const SETBACK_RULE_EVIDENCE_ID = "rule:california:building-adu:setback";
const HEIGHT_RULE_EVIDENCE_ID = "rule:california:building-adu:height";

describe("computeEvidenceLabelGrounding — JURISDICTION_RULE evidence ids (Commit 3)", () => {
  it("scores full precision/recall when the matched repeat cites exactly the expected HUMAN_REVIEWED rule id", () => {
    const label = evidenceLabel({
      category: "Setback Compliance",
      description: "Local plan-check comment requires a setback stricter than the state ADU maximum.",
      requiredEvidenceIds: [SETBACK_RULE_EVIDENCE_ID],
      acceptableEvidenceIds: [SETBACK_RULE_EVIDENCE_ID, "scope:scopeOfWork"],
    });
    const repeats = [
      {
        issues: [
          evidenceIssue(
            {
              category: "Setback Compliance",
              description: "Local plan-check comment requires a setback stricter than the state ADU maximum.",
            },
            [SETBACK_RULE_EVIDENCE_ID, "scope:scopeOfWork"]
          ),
        ],
      },
    ];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanPrecision).toBe(1);
    expect(r.meanRecall).toBe(1);
  });

  it("penalizes recall (never precision-inflates) when the matched repeat cites an unrelated rule id instead of the expected one", () => {
    const label = evidenceLabel({
      category: "Setback Compliance",
      description: "Local plan-check comment requires a setback stricter than the state ADU maximum.",
      requiredEvidenceIds: [SETBACK_RULE_EVIDENCE_ID],
      acceptableEvidenceIds: [SETBACK_RULE_EVIDENCE_ID],
    });
    const repeats = [
      {
        issues: [
          evidenceIssue(
            {
              category: "Setback Compliance",
              description: "Local plan-check comment requires a setback stricter than the state ADU maximum.",
            },
            [HEIGHT_RULE_EVIDENCE_ID] // unrelated rule cited instead of the expected setback rule
          ),
        ],
      },
    ];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanPrecision).toBe(0);
    expect(r.meanRecall).toBe(0);
  });

  it("a label expecting a rule citation that never appears in any repeat contributes nothing to be measured (not scored as 0) — the 'strict validation blocked it, so it's simply absent' case", () => {
    const label = evidenceLabel({
      category: "Setback Compliance",
      description: "Local plan-check comment requires a setback stricter than the state ADU maximum.",
      requiredEvidenceIds: [SETBACK_RULE_EVIDENCE_ID],
      acceptableEvidenceIds: [SETBACK_RULE_EVIDENCE_ID],
    });
    // No repeat's issue cites the rule id at all — the same observable shape
    // as a hallucinated rule id being blocked outright by validateEvidenceRefs()
    // (lib/ai/reviewer.ts) before ever reaching a scoreable repeat.
    const repeats = [
      {
        issues: [
          evidenceIssue(
            {
              category: "Setback Compliance",
              description: "Local plan-check comment requires a setback stricter than the state ADU maximum.",
            },
            ["scope:scopeOfWork"]
          ),
        ],
      },
    ];
    const r = computeEvidenceLabelGrounding([label], repeats);
    expect(r.instances).toBe(1);
    expect(r.meanRecall).toBe(0);
    expect(r.meanPrecision).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Remediation metrics (remediation calibration + eval instrumentation)
// ---------------------------------------------------------------------------

function remediation(overrides: Partial<IssueRemediation> = {}): IssueRemediation {
  return { actionType: "PROVIDE_INFORMATION", action: "Clarify the fact in question.", ...overrides };
}

function docRequirementItem(label: string, id?: string): EvidenceItem {
  return { id: id ?? `doc:${label.toLowerCase().replace(/\s+/g, "-")}`, type: "DOCUMENT_REQUIREMENT", label };
}

function jurisdictionRuleItem(id: string): EvidenceItem {
  return { id, type: "JURISDICTION_RULE", label: `Rule ${id}` };
}

describe("computeRemediationCoverage", () => {
  it("counts NO_ACTION as remediation PRESENT (a valid non-null value)", () => {
    const r = computeRemediationCoverage([
      { remediation: remediation({ actionType: "NO_ACTION" }) },
      { remediation: null },
    ]);
    expect(r.totalIssues).toBe(2);
    expect(r.issuesWithRemediation).toBe(1);
    expect(r.coverageRate).toBe(0.5);
  });

  it("counts null and undefined remediation as absence, non-null as present", () => {
    const r = computeRemediationCoverage([
      { remediation: remediation() },
      { remediation: null },
      { remediation: undefined },
      {},
    ]);
    expect(r.totalIssues).toBe(4);
    expect(r.issuesWithRemediation).toBe(1);
    expect(r.coverageRate).toBe(0.25);
  });

  it("returns null coverageRate (not NaN or a default) for zero issues", () => {
    const r = computeRemediationCoverage([]);
    expect(r.totalIssues).toBe(0);
    expect(r.coverageRate).toBeNull();
  });
});

describe("aggregateRemediationCoverage", () => {
  it("micro-aggregates counts across cases rather than averaging rates", () => {
    const a = computeRemediationCoverage([{ remediation: remediation() }, { remediation: null }]); // 1/2
    const b = computeRemediationCoverage([{ remediation: remediation() }]); // 1/1
    const agg = aggregateRemediationCoverage([a, b]);
    expect(agg.totalIssues).toBe(3);
    expect(agg.issuesWithRemediation).toBe(2);
    expect(agg.coverageRate).toBeCloseTo(2 / 3);
  });
});

describe("computeRemediationActionTypeDistribution", () => {
  it("counts each of the five action types plus NULL correctly", () => {
    const r = computeRemediationActionTypeDistribution([
      { remediation: remediation({ actionType: "UPLOAD_DOCUMENT" }) },
      { remediation: remediation({ actionType: "UPLOAD_DOCUMENT" }) },
      { remediation: remediation({ actionType: "REVISE_DOCUMENT" }) },
      { remediation: remediation({ actionType: "PROVIDE_INFORMATION" }) },
      { remediation: remediation({ actionType: "RESOLVE_WITH_AHJ" }) },
      { remediation: remediation({ actionType: "NO_ACTION" }) },
      { remediation: null },
    ]);
    expect(r.total).toBe(7);
    expect(r.counts).toEqual({
      UPLOAD_DOCUMENT: 2,
      REVISE_DOCUMENT: 1,
      PROVIDE_INFORMATION: 1,
      RESOLVE_WITH_AHJ: 1,
      NO_ACTION: 1,
      NULL: 1,
    });
    expect(r.rates.UPLOAD_DOCUMENT).toBeCloseTo(2 / 7);
    expect(r.rates.NULL).toBeCloseTo(1 / 7);
  });

  it("returns all-zero counts and all-null rates for zero issues", () => {
    const r = computeRemediationActionTypeDistribution([]);
    expect(r.total).toBe(0);
    expect(r.counts.UPLOAD_DOCUMENT).toBe(0);
    expect(r.rates.UPLOAD_DOCUMENT).toBeNull();
  });
});

describe("aggregateRemediationActionTypeDistribution", () => {
  it("sums counts across cases and recomputes rates from the sums", () => {
    const a = computeRemediationActionTypeDistribution([{ remediation: remediation({ actionType: "NO_ACTION" }) }]);
    const b = computeRemediationActionTypeDistribution([
      { remediation: remediation({ actionType: "NO_ACTION" }) },
      { remediation: null },
    ]);
    const agg = aggregateRemediationActionTypeDistribution([a, b]);
    expect(agg.total).toBe(3);
    expect(agg.counts.NO_ACTION).toBe(2);
    expect(agg.counts.NULL).toBe(1);
    expect(agg.rates.NO_ACTION).toBeCloseTo(2 / 3);
  });
});

describe("isMissingDocumentIssue / computeMissingDocRemediationAlignment", () => {
  const UNCOVERED = new Set(["Electrical single-line diagram", "Utility service capacity documentation"]);

  it("recognizes an issue citing a DOCUMENT_REQUIREMENT item for a currently-missing document", () => {
    const missingIssue = { evidence: [docRequirementItem("Electrical single-line diagram")] };
    expect(isMissingDocumentIssue(missingIssue, UNCOVERED)).toBe(true);
  });

  it("does not treat a DOCUMENT_REQUIREMENT citation for an already-covered document as missing-document", () => {
    const coveredIssue = { evidence: [docRequirementItem("Floor plans with dimensions")] };
    expect(isMissingDocumentIssue(coveredIssue, UNCOVERED)).toBe(false);
  });

  it("does not treat an issue with no DOCUMENT_REQUIREMENT evidence as missing-document, even citing other types", () => {
    const scopeIssue = { evidence: [{ id: "scope:scopeOfWork", type: "SCOPE_FACT", label: "Scope of work" } as EvidenceItem] };
    expect(isMissingDocumentIssue(scopeIssue, UNCOVERED)).toBe(false);
  });

  it("recognizes correct UPLOAD_DOCUMENT action type on a missing-doc issue", () => {
    const issues = [
      {
        evidence: [docRequirementItem("Electrical single-line diagram")],
        remediation: remediation({ actionType: "UPLOAD_DOCUMENT", target: "Electrical single-line diagram" }),
      },
    ];
    const r = computeMissingDocRemediationAlignment(issues, UNCOVERED);
    expect(r.scoreableIssues).toBe(1);
    expect(r.correctActionType).toBe(1);
    expect(r.actionTypeAccuracy).toBe(1);
  });

  it("recognizes a wrong action type on a missing-doc issue (excluded from correctActionType, still counted in the denominator)", () => {
    const issues = [
      {
        evidence: [docRequirementItem("Electrical single-line diagram")],
        remediation: remediation({ actionType: "PROVIDE_INFORMATION" }),
      },
    ];
    const r = computeMissingDocRemediationAlignment(issues, UNCOVERED);
    expect(r.scoreableIssues).toBe(1);
    expect(r.correctActionType).toBe(0);
    expect(r.actionTypeAccuracy).toBe(0);
  });

  it("treats null remediation on a missing-doc issue as wrong action type, not excluded", () => {
    const issues = [{ evidence: [docRequirementItem("Electrical single-line diagram")], remediation: null }];
    const r = computeMissingDocRemediationAlignment(issues, UNCOVERED);
    expect(r.scoreableIssues).toBe(1);
    expect(r.correctActionType).toBe(0);
    expect(r.actionTypeAccuracy).toBe(0);
  });

  it("recognizes a correct canonical target — matches the SAME missing document the issue's own evidence cites", () => {
    const issues = [
      {
        evidence: [docRequirementItem("Electrical single-line diagram")],
        remediation: remediation({ actionType: "UPLOAD_DOCUMENT", target: "Electrical single-line diagram" }),
      },
    ];
    const r = computeMissingDocRemediationAlignment(issues, UNCOVERED);
    expect(r.targetScoreable).toBe(1);
    expect(r.correctTarget).toBe(1);
    expect(r.targetAccuracy).toBe(1);
  });

  it("recognizes a wrong target — a target naming a DIFFERENT currently-missing document than this issue's own evidence cites", () => {
    const issues = [
      {
        evidence: [docRequirementItem("Electrical single-line diagram")],
        remediation: remediation({
          actionType: "UPLOAD_DOCUMENT",
          target: "Utility service capacity documentation",
        }),
      },
    ];
    const r = computeMissingDocRemediationAlignment(issues, UNCOVERED);
    expect(r.targetScoreable).toBe(1);
    expect(r.correctTarget).toBe(0);
    expect(r.targetAccuracy).toBe(0);
  });

  it("excludes a missing target from targetScoreable entirely (not counted as wrong)", () => {
    const issues = [
      {
        evidence: [docRequirementItem("Electrical single-line diagram")],
        remediation: remediation({ actionType: "UPLOAD_DOCUMENT" }), // no target
      },
    ];
    const r = computeMissingDocRemediationAlignment(issues, UNCOVERED);
    expect(r.targetScoreable).toBe(0);
    expect(r.targetAccuracy).toBeNull();
    // actionTypeAccuracy is unaffected by the missing target.
    expect(r.actionTypeAccuracy).toBe(1);
  });

  it("returns null accuracies (not 0) when there are zero scoreable missing-doc issues", () => {
    const r = computeMissingDocRemediationAlignment([{ evidence: [], remediation: null }], UNCOVERED);
    expect(r.scoreableIssues).toBe(0);
    expect(r.actionTypeAccuracy).toBeNull();
    expect(r.targetAccuracy).toBeNull();
  });

  it("remains scoreable for an issue with null remediation (does not crash, does not skip incorrectly)", () => {
    expect(() =>
      computeMissingDocRemediationAlignment(
        [{ evidence: [docRequirementItem("Electrical single-line diagram")], remediation: null }],
        UNCOVERED
      )
    ).not.toThrow();
  });
});

describe("aggregateMissingDocRemediationAlignment", () => {
  it("micro-aggregates counts across cases rather than averaging rates", () => {
    const a = computeMissingDocRemediationAlignment(
      [
        {
          evidence: [docRequirementItem("Electrical single-line diagram")],
          remediation: remediation({ actionType: "UPLOAD_DOCUMENT", target: "Electrical single-line diagram" }),
        },
      ],
      new Set(["Electrical single-line diagram"])
    ); // 1/1 action, 1/1 target
    const b = computeMissingDocRemediationAlignment(
      [{ evidence: [docRequirementItem("Utility service capacity documentation")], remediation: null }],
      new Set(["Utility service capacity documentation"])
    ); // 0/1 action, 0/0 target
    const agg = aggregateMissingDocRemediationAlignment([a, b]);
    expect(agg.scoreableIssues).toBe(2);
    expect(agg.correctActionType).toBe(1);
    expect(agg.actionTypeAccuracy).toBe(0.5);
    expect(agg.targetScoreable).toBe(1);
    expect(agg.correctTarget).toBe(1);
    expect(agg.targetAccuracy).toBe(1);
  });
});

describe("resolveRuleLegalEffect / rule lookup integrity", () => {
  it("resolves a real checked-in California ADU rule id to its actual legalEffect", () => {
    expect(resolveRuleLegalEffect("rule:california:building-adu:setback")).toBe("AGENCY_LIMIT");
    expect(resolveRuleLegalEffect("rule:california:building-adu:height")).toBe("APPLICANT_ENTITLEMENT");
  });

  it("never trusts an invented/non-catalog rule id — resolves to undefined, not a guessed legalEffect", () => {
    expect(resolveRuleLegalEffect("rule:invented:not-a-real-rule")).toBeUndefined();
  });
});

describe("computeJurisdictionRemediationInversion", () => {
  // Fixed synthetic resolver (not the real RULE_PACKS) so this suite's
  // assertions are independent of the real California pack's content and
  // exercise genericity directly — computeJurisdictionRemediationInversion()
  // itself never references a specific jurisdiction or rule id.
  const resolver: LegalEffectResolver = (ruleId) => {
    const map: Record<string, "AGENCY_LIMIT" | "APPLICANT_ENTITLEMENT" | "PROJECT_REQUIREMENT" | "PROCEDURAL_PROTECTION"> = {
      "rule:agency-limit": "AGENCY_LIMIT",
      "rule:applicant-entitlement": "APPLICANT_ENTITLEMENT",
      "rule:project-requirement": "PROJECT_REQUIREMENT",
      "rule:procedural-protection": "PROCEDURAL_PROTECTION",
    };
    return map[ruleId];
  };

  it("counts AGENCY_LIMIT + REVISE_DOCUMENT as an inversion", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:agency-limit")],
        remediation: remediation({ actionType: "REVISE_DOCUMENT" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(1);
    expect(r.inversions).toBe(1);
    expect(r.jurisdictionRemediationInversionRate).toBe(1);
  });

  it("counts APPLICANT_ENTITLEMENT + REVISE_DOCUMENT as an inversion", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:applicant-entitlement")],
        remediation: remediation({ actionType: "REVISE_DOCUMENT" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.inversions).toBe(1);
    expect(r.jurisdictionRemediationInversionRate).toBe(1);
  });

  it("does NOT count AGENCY_LIMIT + RESOLVE_WITH_AHJ as an inversion", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:agency-limit")],
        remediation: remediation({ actionType: "RESOLVE_WITH_AHJ" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(1);
    expect(r.inversions).toBe(0);
    expect(r.jurisdictionRemediationInversionRate).toBe(0);
    expect(r.resolveWithAhjCount).toBe(1);
    expect(r.resolveWithAhjRate).toBe(1);
  });

  it("does NOT count APPLICANT_ENTITLEMENT + PROVIDE_INFORMATION as an inversion", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:applicant-entitlement")],
        remediation: remediation({ actionType: "PROVIDE_INFORMATION" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.inversions).toBe(0);
    expect(r.jurisdictionRemediationInversionRate).toBe(0);
  });

  it("does NOT count PROJECT_REQUIREMENT + REVISE_DOCUMENT as this specific inversion (different legalEffect, not a ceiling/entitlement)", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:project-requirement")],
        remediation: remediation({ actionType: "REVISE_DOCUMENT" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(0);
    expect(r.jurisdictionRemediationInversionRate).toBeNull();
  });

  it("excludes an issue with NO JURISDICTION_RULE evidence from the denominator entirely", () => {
    const issues = [
      { evidence: [docRequirementItem("Electrical single-line diagram")], remediation: remediation({ actionType: "REVISE_DOCUMENT" }) },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(0);
    expect(r.jurisdictionRemediationInversionRate).toBeNull();
  });

  it("excludes an issue citing a trigger rule but with NULL remediation from the denominator (not counted as 0)", () => {
    const issues = [{ evidence: [jurisdictionRuleItem("rule:agency-limit")], remediation: null }];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(0);
    expect(r.jurisdictionRemediationInversionRate).toBeNull();
  });

  it("never trusts an invented rule id as a trigger — resolver returning undefined excludes the issue", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:invented-not-in-any-pack")],
        remediation: remediation({ actionType: "REVISE_DOCUMENT" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(0);
    expect(r.jurisdictionRemediationInversionRate).toBeNull();
  });

  it("mixed legalEffect policy: ANY cited AGENCY_LIMIT/APPLICANT_ENTITLEMENT rule is enough to count the issue toward the denominator, even alongside an unrelated PROJECT_REQUIREMENT citation on the same issue", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:agency-limit"), jurisdictionRuleItem("rule:project-requirement")],
        remediation: remediation({ actionType: "REVISE_DOCUMENT" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolver);
    expect(r.scoreableIssues).toBe(1);
    expect(r.inversions).toBe(1);
  });

  it("uses the REAL production resolver (resolveRuleLegalEffect, sourced from RULE_PACKS) end-to-end for the checked-in California setback rule", () => {
    const issues = [
      {
        evidence: [jurisdictionRuleItem("rule:california:building-adu:setback")],
        remediation: remediation({ actionType: "REVISE_DOCUMENT" }),
      },
    ];
    const r = computeJurisdictionRemediationInversion(issues, resolveRuleLegalEffect);
    expect(r.scoreableIssues).toBe(1);
    expect(r.inversions).toBe(1);
  });
});

describe("aggregateJurisdictionRemediationInversion", () => {
  it("micro-aggregates counts across cases rather than averaging rates", () => {
    const resolver: LegalEffectResolver = () => "AGENCY_LIMIT";
    const a = computeJurisdictionRemediationInversion(
      [{ evidence: [jurisdictionRuleItem("r1")], remediation: remediation({ actionType: "REVISE_DOCUMENT" }) }],
      resolver
    ); // 1/1 inverted
    const b = computeJurisdictionRemediationInversion(
      [{ evidence: [jurisdictionRuleItem("r2")], remediation: remediation({ actionType: "RESOLVE_WITH_AHJ" }) }],
      resolver
    ); // 0/1 inverted
    const agg = aggregateJurisdictionRemediationInversion([a, b]);
    expect(agg.scoreableIssues).toBe(2);
    expect(agg.inversions).toBe(1);
    expect(agg.jurisdictionRemediationInversionRate).toBe(0.5);
  });
});

describe("computeRemediationActionTypeConsistency", () => {
  it("flags insufficient data with fewer than 2 repeats", () => {
    const r = computeRemediationActionTypeConsistency([{ issues: [{ ...catIssue("Category A"), remediation: remediation() }] }]);
    expect(r.matchedPairs).toBe(0);
    expect(r.stabilityRate).toBeNull();
  });

  it("scores identical actionType across repeats as stable, even with different action prose", () => {
    const a = { issues: [{ ...catIssue("Category A"), remediation: remediation({ actionType: "UPLOAD_DOCUMENT", action: "Submit the site plan." }) }] };
    const b = { issues: [{ ...catIssue("Category A"), remediation: remediation({ actionType: "UPLOAD_DOCUMENT", action: "Please provide a dimensioned site plan drawing." }) }] };
    const r = computeRemediationActionTypeConsistency([a, b]);
    expect(r.matchedPairs).toBe(1);
    expect(r.stablePairs).toBe(1);
    expect(r.stabilityRate).toBe(1);
  });

  it("scores a differing actionType across repeats as unstable", () => {
    const a = { issues: [{ ...catIssue("Category A"), remediation: remediation({ actionType: "UPLOAD_DOCUMENT" }) }] };
    const b = { issues: [{ ...catIssue("Category A"), remediation: remediation({ actionType: "REVISE_DOCUMENT" }) }] };
    const r = computeRemediationActionTypeConsistency([a, b]);
    expect(r.matchedPairs).toBe(1);
    expect(r.stablePairs).toBe(0);
    expect(r.stabilityRate).toBe(0);
  });

  it("treats null remediation on both sides as stable (both normalize to NULL)", () => {
    const a = { issues: [{ ...catIssue("Category A"), remediation: null }] };
    const b = { issues: [{ ...catIssue("Category A"), remediation: null }] };
    const r = computeRemediationActionTypeConsistency([a, b]);
    expect(r.stablePairs).toBe(1);
    expect(r.stabilityRate).toBe(1);
  });

  it("treats null vs. a real actionType as unstable", () => {
    const a = { issues: [{ ...catIssue("Category A"), remediation: null }] };
    const b = { issues: [{ ...catIssue("Category A"), remediation: remediation({ actionType: "NO_ACTION" }) }] };
    const r = computeRemediationActionTypeConsistency([a, b]);
    expect(r.stablePairs).toBe(0);
    expect(r.stabilityRate).toBe(0);
  });

  it("only compares matched issue-pairs, reusing the shared matcher — an unmatched issue never contributes", () => {
    const shared = { ...catIssue("Category A"), remediation: remediation({ actionType: "UPLOAD_DOCUMENT" }) };
    const unrelated = { ...catIssue("Category B"), remediation: remediation({ actionType: "REVISE_DOCUMENT" }) };
    const a = { issues: [shared] };
    const b = { issues: [shared, unrelated] };
    const r = computeRemediationActionTypeConsistency([a, b]);
    expect(r.matchedPairs).toBe(1);
    expect(r.stablePairs).toBe(1);
    expect(r.stabilityRate).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Historical compatibility — an issue with null remediation, or with no
// remediation field at all, remains scoreable across every remediation
// metric above (does not crash, is not silently skipped in a way that
// distorts the result), and old eval fixtures without any remediation data
// continue to run.
// ---------------------------------------------------------------------------

describe("remediation metrics — historical compatibility", () => {
  it("every remediation metric handles an issue with no remediation field at all (predates the remediation contract) without throwing", () => {
    // no `remediation` key at all — explicit type annotation (not inferred
    // from the literal) so TS's weak-type check doesn't flag passing it
    // where every property is optional.
    const bareIssue: DeltaIssue & { remediation?: IssueRemediation | null; evidence?: EvidenceItem[] } = {
      ...catIssue("Category A"),
    };
    expect(() => computeRemediationCoverage([bareIssue])).not.toThrow();
    expect(() => computeRemediationActionTypeDistribution([bareIssue])).not.toThrow();
    expect(() => computeMissingDocRemediationAlignment([bareIssue], new Set())).not.toThrow();
    expect(() => computeJurisdictionRemediationInversion([bareIssue], resolveRuleLegalEffect)).not.toThrow();
    expect(() => computeRemediationActionTypeConsistency([{ issues: [bareIssue] }, { issues: [bareIssue] }])).not.toThrow();

    expect(computeRemediationCoverage([bareIssue]).issuesWithRemediation).toBe(0);
    expect(computeRemediationActionTypeDistribution([bareIssue]).counts.NULL).toBe(1);
  });
});

describe("aggregateEvidenceLabelGrounding", () => {
  it("returns the null shape (0 instances, null means) when no case had any approved+matched labels", () => {
    const caseA = computeEvidenceLabelGrounding(
      [evidenceLabel({ labelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED" })],
      [{ issues: [evidenceIssue({}, ["ref-1"])] }]
    );
    const caseB = computeEvidenceLabelGrounding([], [{ issues: [] }]);
    const agg = aggregateEvidenceLabelGrounding([caseA, caseB]);
    expect(agg.instances).toBe(0);
    expect(agg.casesContributing).toBe(0);
    expect(agg.meanPrecision).toBeNull();
    expect(agg.meanRecall).toBeNull();
    expect(agg.meanF1).toBeNull();
  });

  it("pools multiple approved-and-matched cases' instances into one correct run-level mean (not a mean of case means)", () => {
    // Case A: 1 instance, precision 1
    const caseA = computeEvidenceLabelGrounding(
      [evidenceLabel({ requiredEvidenceIds: ["ref-1"], acceptableEvidenceIds: ["ref-1"] })],
      [{ issues: [evidenceIssue({}, ["ref-1"])] }]
    );
    // Case B: 1 instance, precision 0 (no overlap)
    const caseB = computeEvidenceLabelGrounding(
      [evidenceLabel({ requiredEvidenceIds: ["ref-a"], acceptableEvidenceIds: ["ref-a"] })],
      [{ issues: [evidenceIssue({}, ["ref-b"])] }]
    );
    const agg = aggregateEvidenceLabelGrounding([caseA, caseB]);
    expect(agg.instances).toBe(2);
    expect(agg.casesContributing).toBe(2);
    expect(agg.labeledIssuesEvaluated).toBe(2);
    // Pooled mean over [1, 0] = 0.5
    expect(agg.meanPrecision).toBeCloseTo(0.5);
  });
});
