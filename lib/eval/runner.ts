import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { runReview, REVIEW_MODEL, PROMPT_VERSION, MOCK_REVIEWER } from "../ai/reviewer";
import { selectProfile, REVIEW_PROFILES_VERSION } from "../ai/review-profiles";
import { computeCoverage } from "../ai/document-coverage";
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
  computeEvidenceRefsPerIssue,
  computeGroundingValidationFailureRate,
  computeIssueLevelConsistency,
  computeJurisdictionRemediationInversion,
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
  resolveRuleLegalEffect,
  type EvidenceConsistencyResult,
  type EvidenceCoverageResult,
  type EvidenceLabelGroundingResult,
  type EvidenceRefsPerIssueStats,
  type GroundingValidationFailureResult,
  type JurisdictionRemediationInversionResult,
  type MatchedIssueOverlapResult,
  type MissingDocMetrics,
  type MissingDocRemediationAlignmentResult,
  type RemediationActionTypeConsistencyResult,
  type RemediationActionTypeDistribution,
  type RemediationCoverageResult,
  type VerdictPrediction,
} from "./metrics";
import type {
  BenchmarkCase,
  BenchmarkRun,
  CaseMetrics,
  CaseResult,
  EvalMetrics,
  RepeatOutcome,
  RunMetadata,
} from "./types";

// buildCaseMetrics() below always populates every evidence-grounding field —
// those fields are declared optional on CaseMetrics itself only to stay
// backward-compatible with metrics data persisted before Commit 3 (see
// lib/eval/types.ts). This narrower type lets the rest of this file consume
// them as always-present without `!` assertions or filtering.
type FreshCaseMetrics = CaseMetrics & {
  matchedIssueOverlap: MatchedIssueOverlapResult;
  evidenceCoverage: EvidenceCoverageResult;
  evidenceRefsPerIssue: EvidenceRefsPerIssueStats;
  evidenceConsistency: EvidenceConsistencyResult;
  groundingValidationFailureRate: GroundingValidationFailureResult;
  evidenceLabelGrounding: EvidenceLabelGroundingResult;
  remediationCoverage: RemediationCoverageResult;
  remediationActionTypeDistribution: RemediationActionTypeDistribution;
  missingDocRemediationAlignment: MissingDocRemediationAlignmentResult;
  jurisdictionRemediationInversion: JurisdictionRemediationInversionResult;
  remediationActionTypeConsistency: RemediationActionTypeConsistencyResult;
};

const DEFAULT_REPEATS = 5;

// ---------------------------------------------------------------------------
// runCase — calls selectProfile() + runReview() N times for one case.
// A thrown validation error (e.g. from validateAndNormalize inside
// runReview) is caught and recorded as validationSucceeded: false rather
// than aborting the whole benchmark.
// ---------------------------------------------------------------------------

export async function runCase(
  benchCase: BenchmarkCase,
  repeats: number = DEFAULT_REPEATS
): Promise<CaseResult> {
  const profile = selectProfile(benchCase.permitType, benchCase.projectType);
  const repeatOutcomes: RepeatOutcome[] = [];

  for (let i = 0; i < repeats; i++) {
    const start = Date.now();
    try {
      const result = await runReview({
        title: benchCase.title,
        address: benchCase.address,
        jurisdiction: benchCase.jurisdiction,
        permitType: benchCase.permitType,
        projectType: benchCase.projectType,
        scopeOfWork: benchCase.scopeOfWork,
        reviewContext: benchCase.reviewContext,
        artifacts: benchCase.artifacts,
        profile,
        // Multi-pack composition (Commit 3) — threaded straight through to
        // ReviewInput's own same-named optional fields, consulted only by
        // buildJurisdictionRuleItems()'s fallback (selectRulePacks()) since
        // no jurisdictionRules is precomputed here. Defaults applied here
        // (not inside runReview()) so this call's shape is self-documenting
        // and matches ReviewInput's own documented default.
        resolvedJurisdictionId: benchCase.resolvedJurisdictionId ?? null,
        resolutionStatus: benchCase.resolutionStatus ?? "UNRESOLVED",
        // Multi-pack composition + Coastal Zone gating (Commit 2) — same
        // pass-through convention as the two trusted-resolver fields above.
        applicabilityFacts: benchCase.applicabilityFacts,
      });
      repeatOutcomes.push({
        repeatIndex: i,
        validationSucceeded: true,
        latencyMs: Date.now() - start,
        result,
      });
    } catch (err) {
      repeatOutcomes.push({
        repeatIndex: i,
        validationSucceeded: false,
        latencyMs: Date.now() - start,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return {
    caseId: benchCase.id,
    profileId: profile.id,
    profileVersion: REVIEW_PROFILES_VERSION,
    requiredDocuments: profile.requiredDocuments,
    repeats: repeatOutcomes,
  };
}

// ---------------------------------------------------------------------------
// Aggregation
// ---------------------------------------------------------------------------

function meanPRF(list: { precision: number; recall: number; f1: number }[]) {
  if (list.length === 0) return { precision: 0, recall: 0, f1: 0 };
  const sum = list.reduce(
    (acc, m) => ({
      precision: acc.precision + m.precision,
      recall: acc.recall + m.recall,
      f1: acc.f1 + m.f1,
    }),
    { precision: 0, recall: 0, f1: 0 }
  );
  return {
    precision: sum.precision / list.length,
    recall: sum.recall / list.length,
    f1: sum.f1 / list.length,
  };
}

function buildCaseMetrics(benchCase: BenchmarkCase, caseResult: CaseResult): FreshCaseMetrics {
  const validRepeats = caseResult.repeats.filter(
    (r): r is Extract<RepeatOutcome, { validationSucceeded: true }> => r.validationSucceeded
  );

  const verdictPredictions: VerdictPrediction[] = caseResult.repeats.map((r) => ({
    expected: benchCase.expected.verdict,
    predicted: r.validationSucceeded ? r.result.verdict : null,
  }));

  const expectedMissingDocs = benchCase.expected.missingDocs.map((d) => d.label);

  const missingDocPerRepeat: MissingDocMetrics[] = validRepeats.map((r) =>
    computeMissingDocMetrics(expectedMissingDocs, r.result.missingDocs, caseResult.requiredDocuments)
  );

  const issueLevelConsistency = computeIssueLevelConsistency(
    validRepeats.map((r) => ({
      verdict: r.result.verdict,
      issues: r.result.issues,
      missingDocs: r.result.missingDocs,
    }))
  );

  const matchedIssueOverlap = computeMatchedIssueOverlap(
    validRepeats.map((r) => ({ issues: r.result.issues }))
  );

  const verdictPairwiseConsistency = computeVerdictPairwiseConsistency(
    validRepeats.map((r) => ({ verdict: r.result.verdict }))
  );

  const missingDocSetConsistency = computeMissingDocSetConsistency(
    validRepeats.map((r) => ({ missingDocs: r.result.missingDocs })),
    caseResult.requiredDocuments
  );

  const verdictSeverityConsistency = computeVerdictSeverityConsistency(
    validRepeats.map((r) => ({
      repeatIndex: r.repeatIndex,
      verdict: r.result.verdict,
      issues: r.result.issues,
    }))
  );

  const validIssues = validRepeats.flatMap((r) => r.result.issues);
  const evidenceCoverage = computeEvidenceCoverage(validIssues);
  const evidenceRefsPerIssue = computeEvidenceRefsPerIssue(validIssues);
  const evidenceConsistency = computeEvidenceConsistency(
    validRepeats.map((r) => ({ issues: r.result.issues }))
  );
  // Grounding-validation failures are drawn from ALL repeats (not just valid
  // ones) — the denominator here is every attempt, since a grounding
  // failure is precisely a repeat that did NOT become a valid repeat.
  const groundingValidationFailureRate = computeGroundingValidationFailureRate(caseResult.repeats);

  // Passes the case's FULL issueEvidence array (provisional labels
  // included) — computeEvidenceLabelGrounding() itself filters to
  // HUMAN_REVIEWED only. See lib/eval/types.ts's ExpectedIssueEvidenceLabel
  // for why labelStatus is structurally compatible without an import here.
  const evidenceLabelGrounding = computeEvidenceLabelGrounding(
    benchCase.expected.issueEvidence ?? [],
    validRepeats.map((r) => ({ issues: r.result.issues }))
  );

  // The SAME currently-missing-document set (computeCoverage().uncovered)
  // lib/ai/reviewer.ts's validateRemediation() uses for THIS case's own
  // artifacts/requiredDocuments — reused here, not a second definition of
  // "missing". See computeMissingDocRemediationAlignment()'s header comment
  // in lib/eval/metrics.ts.
  const uncoveredDocLabels = new Set(
    computeCoverage(caseResult.requiredDocuments, benchCase.artifacts).uncovered
  );

  const remediationCoverage = computeRemediationCoverage(validIssues);
  const remediationActionTypeDistribution = computeRemediationActionTypeDistribution(validIssues);
  const missingDocRemediationAlignment = computeMissingDocRemediationAlignment(
    validIssues,
    uncoveredDocLabels
  );
  // resolveRuleLegalEffect() resolves every JURISDICTION_RULE evidence id
  // against the real checked-in rule-pack data (lib/rules/select-pack.ts) —
  // never trusts a model-authored legalEffect. See lib/eval/metrics.ts.
  const jurisdictionRemediationInversion = computeJurisdictionRemediationInversion(
    validIssues,
    resolveRuleLegalEffect
  );
  const remediationActionTypeConsistency = computeRemediationActionTypeConsistency(
    validRepeats.map((r) => ({ issues: r.result.issues }))
  );

  return {
    caseId: benchCase.id,
    validationSuccessRate: computeValidationSuccessRate(caseResult.repeats),
    verdictAccuracy: computeVerdictAccuracy(verdictPredictions),
    missingDocPerRepeat,
    missingDocMean: meanPRF(missingDocPerRepeat),
    issueLevelConsistency,
    matchedIssueOverlap,
    verdictPairwiseConsistency,
    missingDocSetConsistency,
    verdictSeverityConsistency,
    evidenceCoverage,
    evidenceRefsPerIssue,
    evidenceConsistency,
    groundingValidationFailureRate,
    evidenceLabelGrounding,
    remediationCoverage,
    remediationActionTypeDistribution,
    missingDocRemediationAlignment,
    jurisdictionRemediationInversion,
    remediationActionTypeConsistency,
  };
}

function getGitSha(): string | null {
  try {
    return execSync("git rev-parse HEAD", { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

function buildRunMetadata(repeats: number, caseCount: number): RunMetadata {
  return {
    runId: randomUUID(),
    timestamp: new Date().toISOString(),
    model: REVIEW_MODEL,
    promptVersion: PROMPT_VERSION,
    mock: MOCK_REVIEWER,
    gitSha: getGitSha(),
    repeatsPerCase: repeats,
    caseCount,
  };
}

// ---------------------------------------------------------------------------
// runBenchmark — iterates cases, aggregates, attaches run metadata.
// No DB writes. Cases run sequentially (no concurrency optimization — Phase 2).
// ---------------------------------------------------------------------------

export type RunBenchmarkOptions = {
  repeats?: number;
  caseId?: string;
};

export async function runBenchmark(
  cases: BenchmarkCase[],
  options: RunBenchmarkOptions = {}
): Promise<BenchmarkRun> {
  const repeats = options.repeats ?? DEFAULT_REPEATS;
  const selected = options.caseId ? cases.filter((c) => c.id === options.caseId) : cases;

  if (options.caseId && selected.length === 0) {
    throw new Error(`No benchmark case found with id "${options.caseId}"`);
  }

  const caseResults: CaseResult[] = [];
  for (const benchCase of selected) {
    caseResults.push(await runCase(benchCase, repeats));
  }

  const perCase = selected.map((benchCase, i) => buildCaseMetrics(benchCase, caseResults[i]));

  const allVerdictPredictions: VerdictPrediction[] = selected.flatMap((benchCase, i) =>
    caseResults[i].repeats.map((r) => ({
      expected: benchCase.expected.verdict,
      predicted: r.validationSucceeded ? r.result.verdict : null,
    }))
  );

  const allValidationResults = caseResults.flatMap((cr) =>
    cr.repeats.map((r) => ({ validationSucceeded: r.validationSucceeded }))
  );

  const overallMissingDocMetrics = aggregateMissingDocMetrics(
    perCase.flatMap((c) => c.missingDocPerRepeat)
  );

  // Only cases with >= 2 valid repeats have a real (non-null) agreementRate —
  // see computeIssueLevelConsistency(). A case with insufficient data is
  // excluded from this mean rather than defaulted to a value, so the mean
  // itself becomes null (not silently 100%) when no case had enough data to
  // compare.
  const issueLevelConsistencyRates = perCase
    .map((c) => c.issueLevelConsistency.agreementRate)
    .filter((rate): rate is number => rate !== null);
  const meanIssueLevelConsistencyAgreementRate =
    issueLevelConsistencyRates.length === 0
      ? null
      : issueLevelConsistencyRates.reduce((a, b) => a + b, 0) / issueLevelConsistencyRates.length;

  const overallMatchedIssueOverlap = aggregateMatchedIssueOverlap(
    perCase.map((c) => c.matchedIssueOverlap)
  );

  const overallVerdictPairwiseConsistency = aggregatePairwiseAgreement(
    perCase.map((c) => c.verdictPairwiseConsistency)
  );
  const overallMissingDocSetConsistency = aggregatePairwiseAgreement(
    perCase.map((c) => c.missingDocSetConsistency)
  );
  const overallVerdictSeverityConsistency = aggregateVerdictSeverityConsistency(
    perCase.map((c) => c.verdictSeverityConsistency)
  );

  const overallEvidenceCoverage = aggregateEvidenceCoverage(perCase.map((c) => c.evidenceCoverage));
  const overallEvidenceRefsPerIssue = aggregateEvidenceRefsPerIssue(
    perCase.map((c) => c.evidenceRefsPerIssue)
  );
  // Same "mean of each case's own rate, excluding cases with nothing to
  // compare" style as meanIssueLevelConsistencyAgreementRate above, so the
  // two numbers are directly comparable — see evals/README.md.
  const evidenceConsistencyScores = perCase
    .map((c) => c.evidenceConsistency.meanJaccardSimilarity)
    .filter((score): score is number => score !== null);
  const meanEvidenceConsistencyScore =
    evidenceConsistencyScores.length === 0
      ? null
      : evidenceConsistencyScores.reduce((a, b) => a + b, 0) / evidenceConsistencyScores.length;
  const overallGroundingValidationFailureRate = aggregateGroundingValidationFailureRate(
    perCase.map((c) => c.groundingValidationFailureRate)
  );
  const overallEvidenceLabelGrounding = aggregateEvidenceLabelGrounding(
    perCase.map((c) => c.evidenceLabelGrounding)
  );

  const overallRemediationCoverage = aggregateRemediationCoverage(perCase.map((c) => c.remediationCoverage));
  const overallRemediationActionTypeDistribution = aggregateRemediationActionTypeDistribution(
    perCase.map((c) => c.remediationActionTypeDistribution)
  );
  const overallMissingDocRemediationAlignment = aggregateMissingDocRemediationAlignment(
    perCase.map((c) => c.missingDocRemediationAlignment)
  );
  const overallJurisdictionRemediationInversion = aggregateJurisdictionRemediationInversion(
    perCase.map((c) => c.jurisdictionRemediationInversion)
  );
  // Same "mean of each case's own rate, excluding cases with nothing to
  // compare" style as meanEvidenceConsistencyScore above.
  const remediationConsistencyScores = perCase
    .map((c) => c.remediationActionTypeConsistency.stabilityRate)
    .filter((rate): rate is number => rate !== null);
  const meanRemediationActionTypeConsistency =
    remediationConsistencyScores.length === 0
      ? null
      : remediationConsistencyScores.reduce((a, b) => a + b, 0) / remediationConsistencyScores.length;

  const metrics: EvalMetrics = {
    overallValidationSuccessRate: computeValidationSuccessRate(allValidationResults),
    overallVerdictAccuracy: computeVerdictAccuracy(allVerdictPredictions),
    overallMissingDocMetrics,
    meanIssueLevelConsistencyAgreementRate,
    overallMatchedIssueOverlap,
    overallVerdictPairwiseConsistency,
    overallMissingDocSetConsistency,
    overallVerdictSeverityConsistency,
    overallEvidenceCoverage,
    overallEvidenceRefsPerIssue,
    meanEvidenceConsistencyScore,
    overallGroundingValidationFailureRate,
    overallEvidenceLabelGrounding,
    overallRemediationCoverage,
    overallRemediationActionTypeDistribution,
    overallMissingDocRemediationAlignment,
    overallJurisdictionRemediationInversion,
    meanRemediationActionTypeConsistency,
    perCase,
  };

  return {
    metadata: buildRunMetadata(repeats, selected.length),
    cases: selected,
    caseResults,
    metrics,
  };
}
