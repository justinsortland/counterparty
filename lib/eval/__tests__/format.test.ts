import { describe, it, expect } from "vitest";
import { formatFailures, toMarkdownSummary } from "../format";
import {
  aggregateEvidenceCoverage,
  aggregateEvidenceRefsPerIssue,
  aggregateGroundingValidationFailureRate,
  aggregateMatchedIssueOverlap,
  aggregatePairwiseAgreement,
  aggregateVerdictSeverityConsistency,
  computeEvidenceConsistency,
  computeEvidenceCoverage,
  computeEvidenceRefsPerIssue,
  computeGroundingValidationFailureRate,
  computeIssueLevelConsistency,
  computeMatchedIssueOverlap,
  computeMissingDocMetrics,
  computeMissingDocSetConsistency,
  computeValidationSuccessRate,
  computeVerdictAccuracy,
  computeVerdictPairwiseConsistency,
  computeVerdictSeverityConsistency,
} from "../metrics";
import type { BenchmarkCase, BenchmarkRun, CaseResult } from "../types";
import type { ReviewResult } from "../../ai/reviewer";

// ---------------------------------------------------------------------------
// Fixed fixtures — no live Anthropic call, no runner involved.
// ---------------------------------------------------------------------------

const REQUIRED_DOCS = ["Floor plans with dimensions and room labels", "Elevations (if exterior changes are involved)"];

function makeCase(overrides: Partial<BenchmarkCase> = {}): BenchmarkCase {
  return {
    id: "fixture-case",
    description: "Fixture case for formatter tests",
    title: "Test Remodel",
    address: "123 Test St",
    jurisdiction: "Testville, CA",
    permitType: "BUILDING",
    projectType: "REMODEL",
    scopeOfWork: "Kitchen remodel.",
    reviewContext: null,
    artifacts: [],
    expected: {
      verdict: "CONDITIONAL",
      verdictLabelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED",
      missingDocs: [
        { label: "Elevations (if exterior changes are involved)", labelStatus: "DERIVED_FROM_PROFILE_RULES" },
      ],
    },
    ...overrides,
  };
}

function reviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return {
    verdict: "CONDITIONAL",
    summary: "Looks mostly fine.",
    missingDocs: ["Elevations (if exterior changes are involved)"],
    // A MAJOR issue paired with CONDITIONAL keeps this fixture internally
    // consistent under the production verdict/severity mapping by default
    // (see computeVerdictSeverityConsistency) — tests that want an
    // inconsistent combination should override `issues` or `verdict`
    // explicitly.
    issues: [
      {
        severity: "MAJOR",
        category: "Structural",
        description: "Fixture issue.",
        codeReference: null,
        evidenceRefs: ["scope:scopeOfWork"],
      },
    ],
    rawPayload: {},
    ...overrides,
  };
}

function buildRun(cases: BenchmarkCase[], caseResults: CaseResult[]): BenchmarkRun {
  const perCase = cases.map((c, i) => {
    const cr = caseResults[i];
    const validRepeats = cr.repeats.filter((r) => r.validationSucceeded) as Extract<
      CaseResult["repeats"][number],
      { validationSucceeded: true }
    >[];
    const verdictAccuracy = computeVerdictAccuracy(
      cr.repeats.map((r) => ({
        expected: c.expected.verdict,
        predicted: r.validationSucceeded ? r.result.verdict : null,
      }))
    );
    const missingDocPerRepeat = validRepeats.map((r) =>
      computeMissingDocMetrics(
        c.expected.missingDocs.map((d) => d.label),
        r.result.missingDocs,
        cr.requiredDocuments
      )
    );
    const issueLevelConsistency = computeIssueLevelConsistency(
      validRepeats.map((r) => ({ verdict: r.result.verdict, issues: r.result.issues, missingDocs: r.result.missingDocs }))
    );
    const matchedIssueOverlap = computeMatchedIssueOverlap(validRepeats.map((r) => ({ issues: r.result.issues })));
    const verdictPairwiseConsistency = computeVerdictPairwiseConsistency(
      validRepeats.map((r) => ({ verdict: r.result.verdict }))
    );
    const missingDocSetConsistency = computeMissingDocSetConsistency(
      validRepeats.map((r) => ({ missingDocs: r.result.missingDocs })),
      cr.requiredDocuments
    );
    const verdictSeverityConsistency = computeVerdictSeverityConsistency(
      validRepeats.map((r) => ({ repeatIndex: r.repeatIndex, verdict: r.result.verdict, issues: r.result.issues }))
    );
    const validIssues = validRepeats.flatMap((r) => r.result.issues);
    const evidenceCoverage = computeEvidenceCoverage(validIssues);
    const evidenceRefsPerIssue = computeEvidenceRefsPerIssue(validIssues);
    const evidenceConsistency = computeEvidenceConsistency(validRepeats.map((r) => ({ issues: r.result.issues })));
    const groundingValidationFailureRate = computeGroundingValidationFailureRate(cr.repeats);
    return {
      caseId: c.id,
      validationSuccessRate: computeValidationSuccessRate(cr.repeats),
      verdictAccuracy,
      missingDocPerRepeat,
      missingDocMean:
        missingDocPerRepeat.length === 0
          ? { precision: 0, recall: 0, f1: 0 }
          : {
              precision: missingDocPerRepeat.reduce((s, m) => s + m.precision, 0) / missingDocPerRepeat.length,
              recall: missingDocPerRepeat.reduce((s, m) => s + m.recall, 0) / missingDocPerRepeat.length,
              f1: missingDocPerRepeat.reduce((s, m) => s + m.f1, 0) / missingDocPerRepeat.length,
            },
      issueLevelConsistency,
      matchedIssueOverlap,
      verdictPairwiseConsistency,
      missingDocSetConsistency,
      verdictSeverityConsistency,
      evidenceCoverage,
      evidenceRefsPerIssue,
      evidenceConsistency,
      groundingValidationFailureRate,
    };
  });

  const allValidationResults = caseResults.flatMap((cr) =>
    cr.repeats.map((r) => ({ validationSucceeded: r.validationSucceeded }))
  );
  const allVerdicts = cases.flatMap((c, i) =>
    caseResults[i].repeats.map((r) => ({
      expected: c.expected.verdict,
      predicted: r.validationSucceeded ? r.result.verdict : null,
    }))
  );

  return {
    metadata: {
      runId: "fixture-run-id",
      timestamp: "2026-01-01T00:00:00.000Z",
      model: "claude-fixture",
      promptVersion: "v-fixture",
      mock: true,
      gitSha: "abc123",
      repeatsPerCase: caseResults[0]?.repeats.length ?? 0,
      caseCount: cases.length,
    },
    cases,
    caseResults,
    metrics: {
      overallValidationSuccessRate: computeValidationSuccessRate(allValidationResults),
      overallVerdictAccuracy: computeVerdictAccuracy(allVerdicts),
      overallMissingDocMetrics: {
        instances: perCase.reduce((s, c) => s + c.missingDocPerRepeat.length, 0),
        truePositiveCount: 0,
        falsePositiveCount: 0,
        falseNegativeCount: 0,
        precision: 1,
        recall: 1,
        f1: 1,
      },
      meanIssueLevelConsistencyAgreementRate: 1,
      overallMatchedIssueOverlap: aggregateMatchedIssueOverlap(perCase.map((c) => c.matchedIssueOverlap)),
      overallVerdictPairwiseConsistency: aggregatePairwiseAgreement(perCase.map((c) => c.verdictPairwiseConsistency)),
      overallMissingDocSetConsistency: aggregatePairwiseAgreement(perCase.map((c) => c.missingDocSetConsistency)),
      overallVerdictSeverityConsistency: aggregateVerdictSeverityConsistency(perCase.map((c) => c.verdictSeverityConsistency)),
      overallEvidenceCoverage: aggregateEvidenceCoverage(perCase.map((c) => c.evidenceCoverage)),
      overallEvidenceRefsPerIssue: aggregateEvidenceRefsPerIssue(perCase.map((c) => c.evidenceRefsPerIssue)),
      meanEvidenceConsistencyScore: (() => {
        const scores = perCase
          .map((c) => c.evidenceConsistency.meanJaccardSimilarity)
          .filter((s): s is number => s !== null);
        return scores.length === 0 ? null : scores.reduce((a, b) => a + b, 0) / scores.length;
      })(),
      overallGroundingValidationFailureRate: aggregateGroundingValidationFailureRate(
        perCase.map((c) => c.groundingValidationFailureRate)
      ),
      perCase,
    },
  };
}

// ---------------------------------------------------------------------------

describe("toMarkdownSummary", () => {
  it("renders run metadata, overall metrics, confusion matrix, and per-case rows", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() },
          { repeatIndex: 1, validationSucceeded: true, latencyMs: 12, result: reviewResult() },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const md = toMarkdownSummary(run);

    expect(md).toContain("fixture-run-id");
    expect(md).toContain("claude-fixture");
    expect(md).toContain("## Overall metrics");
    expect(md).toContain("## Verdict confusion matrix");
    expect(md).toContain("## Per-case results");
    expect(md).toContain("fixture-case");
  });

  it("marks consistency as N/A for a case with fewer than 2 valid repeats", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [{ repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() }],
      },
    ];
    const run = buildRun(cases, caseResults);
    const md = toMarkdownSummary(run);
    expect(md).toContain("N/A (< 2 valid repeats)");
  });
});

// ---------------------------------------------------------------------------
// Matched-issue overlap (partial-credit) metrics — Markdown + JSON
// formatting, and backward compatibility with a BenchmarkRun shaped like one
// persisted before this metric existed (fields absent, not null).
// ---------------------------------------------------------------------------

// A longer, real-sentence description (>= 4 significant tokens) than the
// shared `reviewResult()` default's "Fixture issue." — needed so
// computeDelta()'s description-token-overlap matcher actually finds a match
// between two repeats' issues below. Without this, two repeats using the
// short default description would never match (same reason documented next
// to `evidencedReviewResult()` in the evidence-grounding describe block
// below).
function matchableReviewResult(overrides: Partial<ReviewResult> = {}): ReviewResult {
  return reviewResult({
    issues: [
      {
        severity: "MAJOR",
        category: "Structural",
        description: "No structural calculations provided for load-bearing elements affecting the addition.",
        codeReference: null,
        evidenceRefs: ["scope:scopeOfWork"],
      },
    ],
    ...overrides,
  });
}

describe("toMarkdownSummary — matched-issue overlap metrics", () => {
  it("renders matched-issue F1/Jaccard rows with the pooled mean and pair count", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: matchableReviewResult() },
          { repeatIndex: 1, validationSucceeded: true, latencyMs: 12, result: matchableReviewResult() },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const md = toMarkdownSummary(run);

    // Both repeats' single issue is identical, so matched-issue F1 and
    // Jaccard are both a full 100% over 1 pair.
    const f1Line = md.split("\n").find((l) => l.startsWith("| Matched-issue F1"));
    expect(f1Line).toContain("100%");
    expect(f1Line).toContain("(1 pairs)");

    const jaccardLine = md.split("\n").find((l) => l.startsWith("| Matched-issue Jaccard"));
    expect(jaccardLine).toContain("100%");
    expect(jaccardLine).toContain("(1 pairs)");

    expect(md).toContain(
      "Issue-level consistency above gives no partial credit"
    );
  });

  it("serializes the matchedIssueOverlap fields into the run JSON", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: matchableReviewResult() },
          { repeatIndex: 1, validationSucceeded: true, latencyMs: 12, result: matchableReviewResult() },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const json = JSON.parse(JSON.stringify(run));

    expect(json.metrics.overallMatchedIssueOverlap).toEqual({
      pairs: 1,
      meanMatchedIssueF1: 1,
      meanMatchedIssueJaccard: 1,
    });
    expect(json.metrics.perCase[0].matchedIssueOverlap.pairs).toBe(1);
    expect(json.metrics.perCase[0].matchedIssueOverlap.meanMatchedIssueF1).toBe(1);
  });

  it("does not crash and renders N/A when matchedIssueOverlap fields are entirely absent (old/pre-this-commit run shape)", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() },
          { repeatIndex: 1, validationSucceeded: true, latencyMs: 12, result: reviewResult() },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const oldShapedRun: BenchmarkRun = {
      ...run,
      metrics: {
        ...run.metrics,
        overallMatchedIssueOverlap: undefined,
        perCase: run.metrics.perCase.map((c) => ({ ...c, matchedIssueOverlap: undefined })),
      },
    };

    expect(() => toMarkdownSummary(oldShapedRun)).not.toThrow();

    const md = toMarkdownSummary(oldShapedRun);
    const f1Line = md.split("\n").find((l) => l.startsWith("| Matched-issue F1"));
    const jaccardLine = md.split("\n").find((l) => l.startsWith("| Matched-issue Jaccard"));
    expect(f1Line).toContain("N/A");
    expect(f1Line).not.toContain("NaN");
    expect(f1Line).not.toContain("undefined");
    expect(jaccardLine).toContain("N/A");
    expect(jaccardLine).not.toContain("NaN");
    expect(jaccardLine).not.toContain("undefined");
  });
});

// ---------------------------------------------------------------------------
// Evidence grounding metrics (Commit 3) — Markdown + JSON formatting, and
// backward compatibility with a BenchmarkRun shaped like one persisted
// before this metric existed (fields absent, not null).
// ---------------------------------------------------------------------------

describe("toMarkdownSummary — evidence grounding metrics", () => {
  // A longer, real-sentence description (>= 4 significant tokens) than the
  // shared `reviewResult()` default's "Fixture issue." — needed so
  // computeDelta()'s description-token-overlap matcher (lib/ai/review-delta.ts,
  // k=4) actually finds a match between the two repeats' issues below.
  // Without this, computeEvidenceConsistency (which reuses that same
  // matcher) would report 0 matched pairs regardless of evidenceRefs.
  function evidencedReviewResult(): ReviewResult {
    return reviewResult({
      issues: [
        {
          severity: "MAJOR",
          category: "Structural",
          description: "No structural calculations provided for load-bearing elements affecting the addition.",
          codeReference: null,
          evidenceRefs: ["scope:scopeOfWork"],
        },
      ],
    });
  }

  function twoValidRepeatsRun(): BenchmarkRun {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: evidencedReviewResult() },
          { repeatIndex: 1, validationSucceeded: true, latencyMs: 12, result: evidencedReviewResult() },
        ],
      },
    ];
    return buildRun(cases, caseResults);
  }

  it("renders the overall and per-case evidence grounding sections with the expected values", () => {
    const md = toMarkdownSummary(twoValidRepeatsRun());

    expect(md).toContain("## Evidence grounding metrics");
    expect(md).toContain("## Per-case evidence grounding");

    // Both repeats' single issue carries evidenceRefs: ["scope:scopeOfWork"]
    // -> coverage 2/2 = 100%, avg refs/issue = 1.0, evidence consistency
    // (identical evidenceRefs across the matched issue-pair) = 100%, and no
    // repeat failed validation so grounding-validation failure rate = 0%.
    const coverageLine = md.split("\n").find((l) => l.startsWith("| Evidence coverage"));
    expect(coverageLine).toContain("100%");
    expect(coverageLine).toContain("(2/2)");

    const avgRefsLine = md.split("\n").find((l) => l.startsWith("| Avg evidence refs / issue"));
    expect(avgRefsLine).toContain("1.0");

    const consistencyLine = md.split("\n").find((l) => l.startsWith("| Evidence-reference consistency"));
    expect(consistencyLine).toContain("100%");

    const failureRateLine = md.split("\n").find((l) => l.startsWith("| Grounding-validation failure rate"));
    expect(failureRateLine).toContain("0%");
    expect(failureRateLine).toContain("(0/2)");

    const perCaseRow = md.split("\n").find((l) => l.startsWith("| fixture-case") && l.includes("100%"));
    expect(perCaseRow).toBeTruthy();
  });

  it("serializes the evidence-grounding fields into the run JSON", () => {
    const run = twoValidRepeatsRun();
    const json = JSON.parse(JSON.stringify(run));

    expect(json.metrics.overallEvidenceCoverage).toEqual({ totalIssues: 2, issuesWithEvidence: 2, coverageRate: 1 });
    expect(json.metrics.overallEvidenceRefsPerIssue.meanRefsPerIssue).toBe(1);
    expect(json.metrics.meanEvidenceConsistencyScore).toBe(1);
    expect(json.metrics.overallGroundingValidationFailureRate).toEqual({
      total: 2,
      groundingFailureCount: 0,
      groundingValidationFailureRate: 0,
    });
    expect(json.metrics.perCase[0].evidenceConsistency.meanJaccardSimilarity).toBe(1);
  });

  it("does not crash and renders N/A when evidence-grounding fields are entirely absent (old/pre-Commit-3 run shape)", () => {
    const run = twoValidRepeatsRun();
    // Reproduce what an eval run persisted BEFORE this metric existed would
    // look like once loaded back in: the fields are simply absent, not null.
    const oldShapedRun: BenchmarkRun = {
      ...run,
      metrics: {
        ...run.metrics,
        overallEvidenceCoverage: undefined,
        overallEvidenceRefsPerIssue: undefined,
        meanEvidenceConsistencyScore: undefined,
        overallGroundingValidationFailureRate: undefined,
        perCase: run.metrics.perCase.map((c) => ({
          ...c,
          evidenceCoverage: undefined,
          evidenceRefsPerIssue: undefined,
          evidenceConsistency: undefined,
          groundingValidationFailureRate: undefined,
        })),
      },
    };

    expect(() => toMarkdownSummary(oldShapedRun)).not.toThrow();
    expect(() => formatFailures(oldShapedRun)).not.toThrow();

    const md = toMarkdownSummary(oldShapedRun);
    const evidenceSection = md.split("## Evidence grounding metrics")[1].split("## Per-case results")[0];
    expect(evidenceSection).toContain("N/A");
    expect(evidenceSection).not.toContain("NaN");
    expect(evidenceSection).not.toContain("undefined");

    const perCaseEvidenceSection = md.split("## Per-case evidence grounding")[1];
    expect(perCaseEvidenceSection).toContain("N/A");
    expect(perCaseEvidenceSection).not.toContain("NaN");
    expect(perCaseEvidenceSection).not.toContain("undefined");
  });
});

// ---------------------------------------------------------------------------
// Evidence-label grounding (human-reviewed) (Commit 3) — Markdown formatting
// for both the "not measured" (zero HUMAN_REVIEWED labels, the expected
// state immediately after this commit) and "measured" states.
// ---------------------------------------------------------------------------

describe("toMarkdownSummary — evidence-label grounding (human-reviewed)", () => {
  it("renders 'Not measured' with an explanatory note when overallEvidenceLabelGrounding is absent (buildRun()'s default — no case in this test file authors issueEvidence labels)", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [{ repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() }],
      },
    ];
    const run = buildRun(cases, caseResults);
    const md = toMarkdownSummary(run);

    expect(md).toContain("## Evidence-label grounding (human-reviewed)");
    const section = md.split("## Evidence-label grounding (human-reviewed)")[1].split("## Per-case results")[0];
    expect(section).toContain("Not measured");
    expect(section).toContain("HUMAN_REVIEWED");
    expect(section).not.toContain("NaN");
  });

  it("renders the measured state (percentages + counts) when overallEvidenceLabelGrounding has instances > 0", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [{ repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() }],
      },
    ];
    const run = buildRun(cases, caseResults);
    const measuredRun: BenchmarkRun = {
      ...run,
      metrics: {
        ...run.metrics,
        overallEvidenceLabelGrounding: {
          instances: 4,
          labeledIssuesEvaluated: 2,
          casesContributing: 1,
          meanPrecision: 1,
          meanRecall: 0.75,
          meanF1: 0.857,
        },
      },
    };
    const md = toMarkdownSummary(measuredRun);
    const section = md
      .split("## Evidence-label grounding (human-reviewed)")[1]
      .split("## Per-case results")[0];

    expect(section).not.toContain("Not measured");
    expect(section).toContain("100%"); // meanPrecision
    expect(section).toContain("75%"); // meanRecall
    expect(section).toContain("2 (across 1 case(s))"); // labeledIssuesEvaluated / casesContributing
    expect(section).toContain("4"); // instances
  });

  it("does not crash when overallEvidenceLabelGrounding is entirely absent (old/pre-Commit-3 run shape)", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [{ repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() }],
      },
    ];
    const run = buildRun(cases, caseResults);
    const oldShapedRun: BenchmarkRun = {
      ...run,
      metrics: { ...run.metrics, overallEvidenceLabelGrounding: undefined },
    };
    expect(() => toMarkdownSummary(oldShapedRun)).not.toThrow();
    expect(() => formatFailures(oldShapedRun)).not.toThrow();
  });
});

describe("formatFailures", () => {
  it("reports no failures when every repeat matches expected verdict and docs", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [{ repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() }],
      },
    ];
    const run = buildRun(cases, caseResults);
    const out = formatFailures(run);
    expect(out).toContain("No failures");
    expect(out).not.toContain("fixture-case\n");
  });

  it("reports a verdict mismatch with expected vs actual", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult({ verdict: "LIKELY_REJECT" }) },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const out = formatFailures(run);
    expect(out).toContain("## fixture-case");
    expect(out).toContain("expected CONDITIONAL, got LIKELY_REJECT");
  });

  it("reports a production-validation failure with the error message", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          { repeatIndex: 0, validationSucceeded: false, latencyMs: 5, error: "Review parsing failed: invalid JSON" },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const out = formatFailures(run);
    expect(out).toContain("production validation failed");
    expect(out).toContain("Review parsing failed: invalid JSON");
  });

  it("reports missing-doc false positives and false negatives", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
        profileVersion: "v1",
        requiredDocuments: REQUIRED_DOCS,
        repeats: [
          {
            repeatIndex: 0,
            validationSucceeded: true,
            latencyMs: 10,
            result: reviewResult({ missingDocs: ["Floor plans with dimensions and room labels"] }),
          },
        ],
      },
    ];
    const run = buildRun(cases, caseResults);
    const out = formatFailures(run);
    expect(out).toContain("missing-docs");
    expect(out).toContain("false positives");
    expect(out).toContain("false negatives");
  });
});
