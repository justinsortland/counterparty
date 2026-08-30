import { computeMissingDocMetrics, impliedVerdictFromSeverities } from "./metrics";
import type { BenchmarkRun, CaseMetrics } from "./types";
import type { ConfusionMatrix, PairwiseAgreementResult } from "./metrics";

function pct(n: number): string {
  return `${(n * 100).toFixed(0)}%`;
}

/** Renders a possibly-null rate (e.g. consistency with < 2 valid repeats) as "N/A" instead of misleadingly formatting null as 0% or 100%. Also accepts `undefined` so evidence-grounding fields absent from a run persisted before Commit 3 (see lib/eval/types.ts) render as "N/A" rather than crashing — see numOrNA() below for the same convention applied to a plain (non-percentage) number. */
function pctOrNA(n: number | null | undefined): string {
  return n === null || n === undefined ? "N/A" : pct(n);
}

/** Same null/undefined-safe "N/A" convention as pctOrNA() above, for a plain descriptive number (e.g. avg evidence refs/issue) rather than a rate to be rendered as a percentage. */
function numOrNA(n: number | null | undefined, digits = 1): string {
  return n === null || n === undefined ? "N/A" : n.toFixed(digits);
}

/** Renders "num/denom", or "vacuous, none expected/predicted" when denom is 0 rather than a confusing literal "0/0" next to a 100% vacuous-truth rate. */
function countOrVacuous(numerator: number, denominator: number): string {
  return denominator === 0 ? "vacuous, none expected/predicted" : `${numerator}/${denominator}`;
}

/** Renders a PairwiseAgreementResult as "N% (agree/pairs)", or "N/A (< 2 valid repeats)" when insufficientData. */
function pairwiseCell(r: PairwiseAgreementResult): string {
  return r.insufficientData
    ? "N/A (< 2 valid repeats)"
    : `${pct(r.agreementRate as number)} (${r.agreementPairs}/${r.pairs})`;
}

function confusionMatrixTable(matrix: ConfusionMatrix): string {
  const predictedKeys = ["LIKELY_APPROVE", "CONDITIONAL", "LIKELY_REJECT", "INVALID"] as const;
  const expectedKeys = ["LIKELY_APPROVE", "CONDITIONAL", "LIKELY_REJECT"] as const;

  const lines: string[] = [];
  lines.push(`| expected \\ predicted | ${predictedKeys.join(" | ")} |`);
  lines.push(`|---|${predictedKeys.map(() => "---").join("|")}|`);
  for (const expected of expectedKeys) {
    const row = predictedKeys.map((predicted) => matrix[expected][predicted]);
    lines.push(`| ${expected} | ${row.join(" | ")} |`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// toMarkdownSummary — human-readable run summary.
// ---------------------------------------------------------------------------

export function toMarkdownSummary(run: BenchmarkRun): string {
  const { metadata, metrics, caseResults } = run;
  const lines: string[] = [];

  lines.push(`# Eval Run ${metadata.runId}`);
  lines.push("");
  lines.push(`- Timestamp: ${metadata.timestamp}`);
  lines.push(`- Model: ${metadata.model}`);
  lines.push(`- Prompt version: ${metadata.promptVersion}`);
  lines.push(`- Mock reviewer: ${metadata.mock}`);
  lines.push(`- Git SHA: ${metadata.gitSha ?? "unknown"}`);
  lines.push(`- Repeats per case: ${metadata.repeatsPerCase}`);
  lines.push(`- Cases: ${metadata.caseCount} (${metadata.caseCount} cases × ${metadata.repeatsPerCase} repeated observations per case — repeats are NOT independent benchmark examples, see evals/README.md)`);
  lines.push("");

  const allRepeats = caseResults.flatMap((cr) => cr.repeats);
  const validationSucceededCount = allRepeats.filter((r) => r.validationSucceeded).length;

  const issueLevelConsistentCases = metrics.perCase.filter((c) => !c.issueLevelConsistency.insufficientData);
  const totalIssueLevelPairs = issueLevelConsistentCases.reduce(
    (sum, c) => sum + c.issueLevelConsistency.pairs,
    0
  );
  const totalIssueLevelAgreementPairs = issueLevelConsistentCases.reduce(
    (sum, c) => sum + c.issueLevelConsistency.agreementPairs,
    0
  );

  lines.push(`## Overall metrics`);
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  lines.push(
    `| Verdict accuracy | ${pct(metrics.overallVerdictAccuracy.accuracy)} (${metrics.overallVerdictAccuracy.correct}/${metrics.overallVerdictAccuracy.total}) |`
  );
  lines.push(
    `| Production-validation success rate | ${pct(metrics.overallValidationSuccessRate)} (${validationSucceededCount}/${allRepeats.length}) |`
  );
  lines.push(
    `| Missing-doc precision (micro) | ${pct(metrics.overallMissingDocMetrics.precision)} (${countOrVacuous(metrics.overallMissingDocMetrics.truePositiveCount, metrics.overallMissingDocMetrics.truePositiveCount + metrics.overallMissingDocMetrics.falsePositiveCount)}) |`
  );
  lines.push(
    `| Missing-doc recall (micro) | ${pct(metrics.overallMissingDocMetrics.recall)} (${countOrVacuous(metrics.overallMissingDocMetrics.truePositiveCount, metrics.overallMissingDocMetrics.truePositiveCount + metrics.overallMissingDocMetrics.falseNegativeCount)}) |`
  );
  lines.push(`| Missing-doc F1 (micro) | ${pct(metrics.overallMissingDocMetrics.f1)} |`);
  lines.push("");

  lines.push(`## Verdict confusion matrix`);
  lines.push("");
  lines.push(confusionMatrixTable(metrics.overallVerdictAccuracy.confusionMatrix));
  lines.push("");

  // -------------------------------------------------------------------------
  // Consistency metrics — FOUR distinct, independently-computed signals from
  // cross-run repeat data. These are NOT sub-parts of one blended number —
  // see evals/README.md for the precise agreement criteria behind each one.
  // -------------------------------------------------------------------------

  lines.push(`## Consistency metrics (four distinct signals — see evals/README.md)`);
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  lines.push(
    `| Issue-level consistency (mean per-case; verdict + issues + missing docs, computeDelta-based) | ${pctOrNA(metrics.meanIssueLevelConsistencyAgreementRate)}${
      issueLevelConsistentCases.length > 0
        ? ` (${totalIssueLevelAgreementPairs}/${totalIssueLevelPairs} pairs across ${issueLevelConsistentCases.length}/${metrics.perCase.length} cases with >= 2 valid repeats)`
        : " (no case had >= 2 valid repeats to compare)"
    } |`
  );
  lines.push(
    `| Verdict pairwise consistency (verdict only; micro-aggregated) | ${pairwiseCell(metrics.overallVerdictPairwiseConsistency)} |`
  );
  lines.push(
    `| Missing-doc set consistency (canonicalized exact-set match; micro-aggregated) | ${pairwiseCell(metrics.overallMissingDocSetConsistency)} |`
  );
  lines.push(
    `| Verdict/severity semantic consistency (per-repeat, not pairwise — each output checked against its own severities) | ${
      metrics.overallVerdictSeverityConsistency.consistentRate === null
        ? "N/A (no valid repeats)"
        : `${pct(metrics.overallVerdictSeverityConsistency.consistentRate)} (${metrics.overallVerdictSeverityConsistency.consistentCount}/${metrics.overallVerdictSeverityConsistency.total})`
    } |`
  );
  lines.push(
    `| Matched-issue F1 (partial credit; 2·matched/(countA+countB); same matcher, pooled mean across all pairs) | ${pctOrNA(metrics.overallMatchedIssueOverlap?.meanMatchedIssueF1)}${
      metrics.overallMatchedIssueOverlap ? ` (${metrics.overallMatchedIssueOverlap.pairs} pairs)` : ""
    } |`
  );
  lines.push(
    `| Matched-issue Jaccard (partial credit; matched/(countA+countB-matched); same matcher, pooled mean across all pairs) | ${pctOrNA(metrics.overallMatchedIssueOverlap?.meanMatchedIssueJaccard)}${
      metrics.overallMatchedIssueOverlap ? ` (${metrics.overallMatchedIssueOverlap.pairs} pairs)` : ""
    } |`
  );
  lines.push("");
  lines.push(
    `Issue-level consistency above gives no partial credit — one unmatched issue anywhere fails the whole pair. Matched-issue F1/Jaccard quantify partial issue-set overlap using the same issue matcher (matchIssuePairs()/computeDelta()). They are complementary signals, not a replacement for issue-level consistency or for each other.`
  );
  lines.push("");

  // -------------------------------------------------------------------------
  // Evidence grounding metrics (Commit 3) — see evals/README.md "Evidence
  // grounding metrics". Independent of the four consistency signals above;
  // evidenceConsistency in particular is a NEW signal, not a sub-part of
  // issue-level consistency. Fields are read defensively (optional chaining)
  // since they're absent on a BenchmarkRun persisted before this metric
  // existed — see lib/eval/types.ts.
  // -------------------------------------------------------------------------

  lines.push(`## Evidence grounding metrics`);
  lines.push("");
  lines.push(`| Metric | Value |`);
  lines.push(`|---|---|`);
  lines.push(
    `| Evidence coverage (issues with >= 1 evidenceRef / total issues) | ${pctOrNA(metrics.overallEvidenceCoverage?.coverageRate)}${
      metrics.overallEvidenceCoverage
        ? ` (${metrics.overallEvidenceCoverage.issuesWithEvidence}/${metrics.overallEvidenceCoverage.totalIssues})`
        : ""
    } |`
  );
  lines.push(`| Avg evidence refs / issue | ${numOrNA(metrics.overallEvidenceRefsPerIssue?.meanRefsPerIssue)} |`);
  lines.push(
    `| Evidence-reference consistency (mean Jaccard similarity across matched issue-pairs; mean per-case) | ${pctOrNA(metrics.meanEvidenceConsistencyScore)} |`
  );
  lines.push(
    `| Grounding-validation failure rate (repeats that failed validateAndNormalize() specifically on evidenceRefs) | ${pctOrNA(metrics.overallGroundingValidationFailureRate?.groundingValidationFailureRate)}${
      metrics.overallGroundingValidationFailureRate
        ? ` (${metrics.overallGroundingValidationFailureRate.groundingFailureCount}/${metrics.overallGroundingValidationFailureRate.total})`
        : ""
    } |`
  );
  lines.push("");

  // -------------------------------------------------------------------------
  // Human-reviewed evidence-label grounding (Commit 3) — see evals/README.md
  // "Evidence-label grounding (human-reviewed)". Distinct from the evidence
  // grounding metrics section above (which has no external ground truth).
  // Only labels with labelStatus === "HUMAN_REVIEWED" ever contribute; as of
  // Commit 3 that is zero everywhere, so this section renders "Not measured"
  // with an explanatory note rather than a misleading 0%/100%. Provisional
  // candidate labels (if any exist on the loaded cases) are DELIBERATELY not
  // listed here — they are eval-authoring metadata pending human review, not
  // a model-quality result.
  // -------------------------------------------------------------------------

  lines.push(`## Evidence-label grounding (human-reviewed)`);
  lines.push("");
  const labelGrounding = metrics.overallEvidenceLabelGrounding;
  if (!labelGrounding || labelGrounding.instances === 0) {
    lines.push(
      `Not measured — no HUMAN_REVIEWED expected-evidence labels currently exist (or none matched an actual issue in this run). Candidate/provisional labels may exist on some cases but are excluded from this metric until a human reviews and approves them (labelStatus: "HUMAN_REVIEWED").`
    );
  } else {
    lines.push(`| Metric | Value |`);
    lines.push(`|---|---|`);
    lines.push(`| Evidence-label precision | ${pctOrNA(labelGrounding.meanPrecision)} |`);
    lines.push(`| Evidence-label recall | ${pctOrNA(labelGrounding.meanRecall)} |`);
    lines.push(`| Evidence-label F1 | ${pctOrNA(labelGrounding.meanF1)} |`);
    lines.push(
      `| Labeled expected issues evaluated | ${labelGrounding.labeledIssuesEvaluated} (across ${labelGrounding.casesContributing} case(s)) |`
    );
    lines.push(`| Scored instances (label × matched valid repeat) | ${labelGrounding.instances} |`);
  }
  lines.push("");

  lines.push(`## Per-case results`);
  lines.push("");
  lines.push(
    `| Case | Verdict acc. | Production validation | Missing-doc F1 (mean) | Issue-level consistency | Verdict pairwise | Missing-doc set | Verdict/severity |`
  );
  lines.push(`|---|---|---|---|---|---|---|---|`);
  for (const c of metrics.perCase) {
    const cr = caseResults.find((r) => r.caseId === c.caseId);
    const repeatCount = cr?.repeats.length ?? 0;
    const validCount = cr?.repeats.filter((r) => r.validationSucceeded).length ?? 0;
    lines.push(
      `| ${c.caseId} | ${pct(c.verdictAccuracy.accuracy)} | ${pct(c.validationSuccessRate)} (${validCount}/${repeatCount}) | ${pct(c.missingDocMean.f1)} | ${pairwiseCell(c.issueLevelConsistency)} | ${pairwiseCell(c.verdictPairwiseConsistency)} | ${pairwiseCell(c.missingDocSetConsistency)} | ${verdictSeverityCell(c)} |`
    );
  }
  lines.push("");

  lines.push(`## Per-case evidence grounding`);
  lines.push("");
  lines.push(`| Case | Evidence coverage | Avg refs/issue | Evidence consistency | Grounding-validation failure rate |`);
  lines.push(`|---|---|---|---|---|`);
  for (const c of metrics.perCase) {
    lines.push(
      `| ${c.caseId} | ${pctOrNA(c.evidenceCoverage?.coverageRate)} | ${numOrNA(c.evidenceRefsPerIssue?.meanRefsPerIssue)} | ${pctOrNA(c.evidenceConsistency?.meanJaccardSimilarity)} | ${pctOrNA(c.groundingValidationFailureRate?.groundingValidationFailureRate)} |`
    );
  }
  lines.push("");

  return lines.join("\n");
}

function verdictSeverityCell(c: CaseMetrics): string {
  const r = c.verdictSeverityConsistency;
  return r.consistentRate === null
    ? "N/A (0 valid repeats)"
    : `${pct(r.consistentRate)} (${r.consistentCount}/${r.total})`;
}

// ---------------------------------------------------------------------------
// formatFailures — case-level failure detail: expected vs actual, which
// metric(s) failed, model/config, run ID.
// ---------------------------------------------------------------------------

export function formatFailures(run: BenchmarkRun): string {
  const { metadata } = run;
  const lines: string[] = [];

  lines.push(`# Eval Failures — Run ${metadata.runId}`);
  lines.push("");
  lines.push(
    `Model: ${metadata.model} | Prompt: ${metadata.promptVersion} | Mock: ${metadata.mock} | Git SHA: ${metadata.gitSha ?? "unknown"}`
  );
  lines.push("");

  let anyFailures = false;

  for (const benchCase of run.cases) {
    const caseResult = run.caseResults.find((cr) => cr.caseId === benchCase.id);
    if (!caseResult) continue;

    const caseFailureLines: string[] = [];

    for (const repeat of caseResult.repeats) {
      if (!repeat.validationSucceeded) {
        caseFailureLines.push(`- Repeat ${repeat.repeatIndex}: production validation failed — ${repeat.error}`);
        continue;
      }

      const failedMetrics: string[] = [];

      if (repeat.result.verdict !== benchCase.expected.verdict) {
        failedMetrics.push(
          `verdict (expected ${benchCase.expected.verdict}, got ${repeat.result.verdict})`
        );
      }

      const impliedVerdict = impliedVerdictFromSeverities(repeat.result.issues);
      if (impliedVerdict !== repeat.result.verdict) {
        failedMetrics.push(
          `verdict/severity semantic inconsistency (verdict ${repeat.result.verdict}, but this repeat's own issue severities imply ${impliedVerdict} under the production verdict/severity mapping — see evals/README.md)`
        );
      }

      const expectedDocs = benchCase.expected.missingDocs.map((d) => d.label);
      const docMetrics = computeMissingDocMetrics(
        expectedDocs,
        repeat.result.missingDocs,
        caseResult.requiredDocuments
      );
      if (docMetrics.falsePositives.length > 0 || docMetrics.falseNegatives.length > 0) {
        failedMetrics.push(
          `missing-docs (false positives: [${docMetrics.falsePositives.join(", ") || "none"}], false negatives: [${docMetrics.falseNegatives.join(", ") || "none"}])`
        );
      }

      if (failedMetrics.length > 0) {
        caseFailureLines.push(`- Repeat ${repeat.repeatIndex}: ${failedMetrics.join("; ")}`);
      }
    }

    if (caseFailureLines.length > 0) {
      anyFailures = true;
      lines.push(`## ${benchCase.id}`);
      lines.push(
        `Expected verdict: ${benchCase.expected.verdict} (${benchCase.expected.verdictLabelStatus})`
      );
      lines.push(...caseFailureLines);
      lines.push("");
    }
  }

  if (!anyFailures) {
    lines.push("No failures — every repeat matched the expected verdict and missing-doc labels exactly.");
  }

  return lines.join("\n");
}
