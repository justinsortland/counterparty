import { randomUUID } from "node:crypto";
import { execSync } from "node:child_process";
import { runReview, REVIEW_MODEL, PROMPT_VERSION, MOCK_REVIEWER } from "../ai/reviewer";
import { selectProfile } from "../ai/review-profiles";
import {
  aggregateMissingDocMetrics,
  aggregatePairwiseAgreement,
  aggregateVerdictSeverityConsistency,
  computeIssueLevelConsistency,
  computeMissingDocMetrics,
  computeMissingDocSetConsistency,
  computeValidationSuccessRate,
  computeVerdictAccuracy,
  computeVerdictPairwiseConsistency,
  computeVerdictSeverityConsistency,
  type MissingDocMetrics,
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

function buildCaseMetrics(benchCase: BenchmarkCase, caseResult: CaseResult): CaseMetrics {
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

  return {
    caseId: benchCase.id,
    validationSuccessRate: computeValidationSuccessRate(caseResult.repeats),
    verdictAccuracy: computeVerdictAccuracy(verdictPredictions),
    missingDocPerRepeat,
    missingDocMean: meanPRF(missingDocPerRepeat),
    issueLevelConsistency,
    verdictPairwiseConsistency,
    missingDocSetConsistency,
    verdictSeverityConsistency,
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

  const overallVerdictPairwiseConsistency = aggregatePairwiseAgreement(
    perCase.map((c) => c.verdictPairwiseConsistency)
  );
  const overallMissingDocSetConsistency = aggregatePairwiseAgreement(
    perCase.map((c) => c.missingDocSetConsistency)
  );
  const overallVerdictSeverityConsistency = aggregateVerdictSeverityConsistency(
    perCase.map((c) => c.verdictSeverityConsistency)
  );

  const metrics: EvalMetrics = {
    overallValidationSuccessRate: computeValidationSuccessRate(allValidationResults),
    overallVerdictAccuracy: computeVerdictAccuracy(allVerdictPredictions),
    overallMissingDocMetrics,
    meanIssueLevelConsistencyAgreementRate,
    overallVerdictPairwiseConsistency,
    overallMissingDocSetConsistency,
    overallVerdictSeverityConsistency,
    perCase,
  };

  return {
    metadata: buildRunMetadata(repeats, selected.length),
    cases: selected,
    caseResults,
    metrics,
  };
}
