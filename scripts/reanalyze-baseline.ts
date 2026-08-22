/**
 * Standalone re-analysis script — NOT part of the live harness run path.
 *
 * Reads an already-persisted eval run result JSON from disk (default: the
 * frozen live baseline run 8caa2f4a-85ad-41c3-9bef-8961982766b6) and
 * recomputes the four decomposed consistency metrics (verdict pairwise,
 * missing-doc set, issue-level, verdict/severity semantic) purely from the
 * raw per-repeat data already saved on disk. Makes NO Anthropic API calls —
 * pure re-computation over persisted data via lib/eval/metrics.ts.
 *
 * Also re-confirms the pre-existing metrics (verdict accuracy, missing-doc
 * P/R/F1, and issue-level consistency) still compute the same values as
 * originally recorded, as a sanity check. The baseline run predates the
 * issueLevelConsistency rename, so its saved JSON uses the OLD field names
 * (`consistency`, `meanConsistencyAgreementRate`) — this script reads the
 * raw JSON loosely (not asserting the current lib/eval/types.ts shape) and
 * compares against those old field names explicitly.
 *
 * Writes a NEW, separate, clearly-named derived-analysis file. Never
 * overwrites or mutates the original frozen run artifact.
 *
 * Usage:
 *   npx tsx scripts/reanalyze-baseline.ts [runId] [--output evals/results]
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { IssueSeverity, ReviewVerdict } from "@prisma/client";
import {
  aggregateMissingDocMetrics,
  aggregatePairwiseAgreement,
  aggregateVerdictSeverityConsistency,
  computeIssueLevelConsistency,
  computeMissingDocMetrics,
  computeMissingDocSetConsistency,
  computeVerdictAccuracy,
  computeVerdictPairwiseConsistency,
  computeVerdictSeverityConsistency,
  type VerdictPrediction,
} from "../lib/eval/metrics";

const DEFAULT_RUN_ID = "8caa2f4a-85ad-41c3-9bef-8961982766b6";

function parseArgs(argv: string[]): { runId: string; resultsDir: string } {
  let runId = DEFAULT_RUN_ID;
  let resultsDir = "evals/results";

  const outputIdx = argv.indexOf("--output");
  if (outputIdx !== -1 && argv[outputIdx + 1]) resultsDir = argv[outputIdx + 1];

  const positional = argv.filter((a, i) => !a.startsWith("--") && argv[i - 1] !== "--output");
  if (positional[0]) runId = positional[0];

  return { runId, resultsDir };
}

// ---------------------------------------------------------------------------
// Raw shape read from the persisted JSON — deliberately loose rather than
// asserting the CURRENT lib/eval/types.ts BenchmarkRun shape, since a run
// persisted before the issueLevelConsistency rename (like the baseline this
// script defaults to) uses the OLD field names.
// ---------------------------------------------------------------------------

type RawIssue = { severity: string };

type RawRepeat =
  | {
      repeatIndex: number;
      validationSucceeded: true;
      result: { verdict: string; missingDocs: string[]; issues: RawIssue[] };
    }
  | { repeatIndex: number; validationSucceeded: false; error: string };

type RawCaseResult = {
  caseId: string;
  requiredDocuments: string[];
  repeats: RawRepeat[];
};

type RawCase = {
  id: string;
  expected: { verdict: string; missingDocs: { label: string }[] };
};

type RawConsistency = {
  pairs: number;
  agreementPairs: number;
  agreementRate: number | null;
  insufficientData: boolean;
};

type RawRun = {
  metadata: { runId: string; model: string; promptVersion: string; mock: boolean; repeatsPerCase: number; caseCount: number };
  cases: RawCase[];
  caseResults: RawCaseResult[];
  metrics: {
    overallVerdictAccuracy: { accuracy: number; correct: number; total: number };
    overallMissingDocMetrics: { precision: number; recall: number; f1: number; instances: number };
    // OLD field names — this run predates the rename to issueLevelConsistency / meanIssueLevelConsistencyAgreementRate.
    meanConsistencyAgreementRate: number | null;
    perCase: { caseId: string; consistency: RawConsistency }[];
  };
};

function validRepeatsOf(cr: RawCaseResult) {
  return cr.repeats.filter(
    (r): r is Extract<RawRepeat, { validationSucceeded: true }> => r.validationSucceeded
  );
}

function main(): void {
  const { runId, resultsDir } = parseArgs(process.argv.slice(2));
  const inputPath = path.resolve(process.cwd(), resultsDir, `${runId}.json`);

  if (!existsSync(inputPath)) {
    throw new Error(`No saved result JSON found at ${inputPath}`);
  }

  const raw = JSON.parse(readFileSync(inputPath, "utf8")) as RawRun;
  console.log(
    `[reanalyze] loaded run ${raw.metadata.runId} (model=${raw.metadata.model} prompt=${raw.metadata.promptVersion} mock=${raw.metadata.mock} cases=${raw.metadata.caseCount} repeatsPerCase=${raw.metadata.repeatsPerCase})`
  );

  // ---------------------------------------------------------------------
  // Sanity check — re-confirm pre-existing metrics recompute identically.
  // ---------------------------------------------------------------------

  const allVerdictPredictions: VerdictPrediction[] = raw.cases.flatMap((c) => {
    const cr = raw.caseResults.find((r) => r.caseId === c.id)!;
    return cr.repeats.map((r) => ({
      expected: c.expected.verdict as ReviewVerdict,
      predicted: r.validationSucceeded ? (r.result.verdict as ReviewVerdict) : null,
    }));
  });
  const recomputedVerdictAccuracy = computeVerdictAccuracy(allVerdictPredictions);

  const allMissingDocMetrics = raw.cases.map((c) => {
    const cr = raw.caseResults.find((r) => r.caseId === c.id)!;
    return validRepeatsOf(cr).map((r) =>
      computeMissingDocMetrics(
        c.expected.missingDocs.map((d) => d.label),
        r.result.missingDocs,
        cr.requiredDocuments
      )
    );
  });
  const recomputedMissingDocMetrics = aggregateMissingDocMetrics(allMissingDocMetrics.flat());

  const perCaseIssueLevelSanity = raw.caseResults.map((cr) => {
    const recomputed = computeIssueLevelConsistency(
      validRepeatsOf(cr).map((r) => ({
        verdict: r.result.verdict as ReviewVerdict,
        issues: r.result.issues as { severity: IssueSeverity; category: string; description: string; codeReference: string | null }[],
        missingDocs: r.result.missingDocs,
      }))
    );
    const original = raw.metrics.perCase.find((p) => p.caseId === cr.caseId)?.consistency ?? null;
    return {
      caseId: cr.caseId,
      recomputedAgreementRate: recomputed.agreementRate,
      originalAgreementRate: original?.agreementRate ?? null,
      match: recomputed.agreementRate === (original?.agreementRate ?? null),
    };
  });

  const issueLevelRates = perCaseIssueLevelSanity
    .map((p) => p.recomputedAgreementRate)
    .filter((r): r is number => r !== null);
  const recomputedMeanIssueLevel =
    issueLevelRates.length === 0 ? null : issueLevelRates.reduce((a, b) => a + b, 0) / issueLevelRates.length;

  const sanityCheck = {
    verdictAccuracy: {
      recomputed: recomputedVerdictAccuracy,
      original: raw.metrics.overallVerdictAccuracy,
      match: recomputedVerdictAccuracy.accuracy === raw.metrics.overallVerdictAccuracy.accuracy,
    },
    overallMissingDocMetrics: {
      recomputed: recomputedMissingDocMetrics,
      original: raw.metrics.overallMissingDocMetrics,
      match:
        recomputedMissingDocMetrics.precision === raw.metrics.overallMissingDocMetrics.precision &&
        recomputedMissingDocMetrics.recall === raw.metrics.overallMissingDocMetrics.recall &&
        recomputedMissingDocMetrics.f1 === raw.metrics.overallMissingDocMetrics.f1,
    },
    perCaseIssueLevelConsistency: perCaseIssueLevelSanity,
    meanIssueLevelConsistencyAgreementRate: {
      recomputed: recomputedMeanIssueLevel,
      original: raw.metrics.meanConsistencyAgreementRate,
      match: recomputedMeanIssueLevel === raw.metrics.meanConsistencyAgreementRate,
    },
  };

  // ---------------------------------------------------------------------
  // The four decomposed metrics
  // ---------------------------------------------------------------------

  const perCase = raw.caseResults.map((cr) => {
    const valid = validRepeatsOf(cr);

    const verdictPairwiseConsistency = computeVerdictPairwiseConsistency(
      valid.map((r) => ({ verdict: r.result.verdict as ReviewVerdict }))
    );
    const missingDocSetConsistency = computeMissingDocSetConsistency(
      valid.map((r) => ({ missingDocs: r.result.missingDocs })),
      cr.requiredDocuments
    );
    const issueLevelConsistency = computeIssueLevelConsistency(
      valid.map((r) => ({
        verdict: r.result.verdict as ReviewVerdict,
        issues: r.result.issues as { severity: IssueSeverity; category: string; description: string; codeReference: string | null }[],
        missingDocs: r.result.missingDocs,
      }))
    );
    const verdictSeverityConsistency = computeVerdictSeverityConsistency(
      valid.map((r) => ({
        repeatIndex: r.repeatIndex,
        verdict: r.result.verdict as ReviewVerdict,
        issues: r.result.issues.map((i) => ({ severity: i.severity as IssueSeverity })),
      }))
    );

    return {
      caseId: cr.caseId,
      validRepeatCount: valid.length,
      verdictPairwiseConsistency,
      missingDocSetConsistency,
      issueLevelConsistency,
      verdictSeverityConsistency,
    };
  });

  const overallVerdictPairwiseConsistency = aggregatePairwiseAgreement(
    perCase.map((c) => c.verdictPairwiseConsistency)
  );
  const overallMissingDocSetConsistency = aggregatePairwiseAgreement(
    perCase.map((c) => c.missingDocSetConsistency)
  );
  const overallVerdictSeverityConsistency = aggregateVerdictSeverityConsistency(
    perCase.map((c) => c.verdictSeverityConsistency)
  );

  const output = {
    derivedFrom: {
      sourceRunId: raw.metadata.runId,
      sourceFile: `${runId}.json`,
      note:
        "Derived-analysis artifact — NOT the original frozen run. Computed purely from the source file's already-persisted per-repeat data, no live API calls. Source file was NOT modified.",
    },
    generatedAt: new Date().toISOString(),
    sanityCheck,
    perCase,
    overall: {
      overallVerdictPairwiseConsistency,
      overallMissingDocSetConsistency,
      meanIssueLevelConsistencyAgreementRate: recomputedMeanIssueLevel,
      overallVerdictSeverityConsistency,
    },
  };

  const outputDir = path.resolve(process.cwd(), resultsDir);
  const outputPath = path.join(outputDir, `${runId}.decomposed-consistency.json`);
  writeFileSync(outputPath, JSON.stringify(output, null, 2));

  console.log(`[reanalyze] sanity check — verdict accuracy match: ${sanityCheck.verdictAccuracy.match}`);
  console.log(`[reanalyze] sanity check — missing-doc metrics match: ${sanityCheck.overallMissingDocMetrics.match}`);
  console.log(
    `[reanalyze] sanity check — mean issue-level consistency match: ${sanityCheck.meanIssueLevelConsistencyAgreementRate.match} (recomputed=${recomputedMeanIssueLevel}, original=${raw.metrics.meanConsistencyAgreementRate})`
  );
  console.log(
    `[reanalyze] verdict pairwise consistency: ${overallVerdictPairwiseConsistency.agreementRate === null ? "N/A" : `${(overallVerdictPairwiseConsistency.agreementRate * 100).toFixed(1)}%`} (${overallVerdictPairwiseConsistency.agreementPairs}/${overallVerdictPairwiseConsistency.pairs})`
  );
  console.log(
    `[reanalyze] missing-doc set consistency: ${overallMissingDocSetConsistency.agreementRate === null ? "N/A" : `${(overallMissingDocSetConsistency.agreementRate * 100).toFixed(1)}%`} (${overallMissingDocSetConsistency.agreementPairs}/${overallMissingDocSetConsistency.pairs})`
  );
  console.log(
    `[reanalyze] verdict/severity semantic consistency: ${overallVerdictSeverityConsistency.consistentRate === null ? "N/A" : `${(overallVerdictSeverityConsistency.consistentRate * 100).toFixed(1)}%`} (${overallVerdictSeverityConsistency.consistentCount}/${overallVerdictSeverityConsistency.total})`
  );
  console.log(`[reanalyze] wrote ${outputPath}`);
}

main();
