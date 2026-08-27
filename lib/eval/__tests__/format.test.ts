import { describe, it, expect } from "vitest";
import { formatFailures, toMarkdownSummary } from "../format";
import {
  aggregatePairwiseAgreement,
  aggregateVerdictSeverityConsistency,
  computeIssueLevelConsistency,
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
      verdictPairwiseConsistency,
      missingDocSetConsistency,
      verdictSeverityConsistency,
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
      overallVerdictPairwiseConsistency: aggregatePairwiseAgreement(perCase.map((c) => c.verdictPairwiseConsistency)),
      overallMissingDocSetConsistency: aggregatePairwiseAgreement(perCase.map((c) => c.missingDocSetConsistency)),
      overallVerdictSeverityConsistency: aggregateVerdictSeverityConsistency(perCase.map((c) => c.verdictSeverityConsistency)),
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
        requiredDocuments: REQUIRED_DOCS,
        repeats: [{ repeatIndex: 0, validationSucceeded: true, latencyMs: 10, result: reviewResult() }],
      },
    ];
    const run = buildRun(cases, caseResults);
    const md = toMarkdownSummary(run);
    expect(md).toContain("N/A (< 2 valid repeats)");
  });
});

describe("formatFailures", () => {
  it("reports no failures when every repeat matches expected verdict and docs", () => {
    const cases = [makeCase()];
    const caseResults: CaseResult[] = [
      {
        caseId: "fixture-case",
        profileId: "building-remodel-addition",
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
