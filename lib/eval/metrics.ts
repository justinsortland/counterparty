import type { IssueSeverity, ReviewVerdict } from "@prisma/client";
import { canonicalizeMissingDocs } from "../ai/document-coverage";
import { computeDelta, type DeltaIssue } from "../ai/review-delta";

// ---------------------------------------------------------------------------
// Pure metric functions. No I/O, no Anthropic calls — everything here takes
// plain data in and returns plain data out so it can be unit tested without
// running the harness.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Verdict accuracy + confusion matrix
// ---------------------------------------------------------------------------

const VERDICTS: ReviewVerdict[] = ["LIKELY_APPROVE", "CONDITIONAL", "LIKELY_REJECT"];

export type VerdictPrediction = {
  expected: ReviewVerdict;
  /** null = the repeat failed production validation (validateAndNormalize threw) and produced no usable verdict */
  predicted: ReviewVerdict | null;
};

/** Predicted-axis key. Ground truth is always a real verdict; predictions can be "INVALID". */
type PredictedKey = ReviewVerdict | "INVALID";

export type ConfusionMatrix = Record<ReviewVerdict, Record<PredictedKey, number>>;

export type VerdictAccuracyResult = {
  total: number;
  correct: number;
  /** correct / total, 0 when total === 0 */
  accuracy: number;
  confusionMatrix: ConfusionMatrix;
};

export function computeVerdictAccuracy(predictions: VerdictPrediction[]): VerdictAccuracyResult {
  const confusionMatrix = Object.fromEntries(
    VERDICTS.map((expected) => [
      expected,
      Object.fromEntries([...VERDICTS, "INVALID"].map((predicted) => [predicted, 0])),
    ])
  ) as ConfusionMatrix;

  let correct = 0;
  for (const { expected, predicted } of predictions) {
    const predictedKey: PredictedKey = predicted ?? "INVALID";
    confusionMatrix[expected][predictedKey] += 1;
    if (predicted === expected) correct++;
  }

  return {
    total: predictions.length,
    correct,
    accuracy: predictions.length === 0 ? 0 : correct / predictions.length,
    confusionMatrix,
  };
}

// ---------------------------------------------------------------------------
// Missing-doc precision / recall / F1
//
// Both the expected and predicted lists are run through the SAME
// canonicalizeMissingDocs() used in production (lib/ai/document-coverage.ts)
// before comparison, so a predicted label that differs only by the
// phrasing variance canonicalizeMissingDocs already collapses (e.g. a
// parenthetical suffix) is treated as the same label as the canonical
// requiredDocuments string — not as a miss. Comparison after canonicalization
// is exact (case/whitespace-insensitive) string match, not fuzzy text
// matching. Duplicate labels collapse to a single instance (set semantics).
//
// Precision/recall use the standard "vacuous truth" convention for the
// zero-denominator case: precision = 1 when nothing was predicted (nothing
// was predicted wrong), recall = 1 when nothing was expected (nothing was
// missed). This avoids penalizing a case that legitimately has zero missing
// docs.
// ---------------------------------------------------------------------------

export type MissingDocMetrics = {
  truePositives: string[];
  falsePositives: string[];
  falseNegatives: string[];
  precision: number;
  recall: number;
  f1: number;
};

function canonicalSet(docs: string[], requiredDocuments: string[]): Set<string> {
  return new Set(
    canonicalizeMissingDocs(docs, requiredDocuments).map((d) => d.trim().toLowerCase())
  );
}

export function computeMissingDocMetrics(
  expected: string[],
  predicted: string[],
  requiredDocuments: string[]
): MissingDocMetrics {
  const expectedSet = canonicalSet(expected, requiredDocuments);
  const predictedSet = canonicalSet(predicted, requiredDocuments);

  const truePositives = [...predictedSet].filter((d) => expectedSet.has(d));
  const falsePositives = [...predictedSet].filter((d) => !expectedSet.has(d));
  const falseNegatives = [...expectedSet].filter((d) => !predictedSet.has(d));

  const tp = truePositives.length;
  const fp = falsePositives.length;
  const fn = falseNegatives.length;

  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  return { truePositives, falsePositives, falseNegatives, precision, recall, f1 };
}

export type MissingDocAggregate = {
  instances: number;
  truePositiveCount: number;
  falsePositiveCount: number;
  falseNegativeCount: number;
  precision: number;
  recall: number;
  f1: number;
};

/**
 * Micro-aggregate (sum tp/fp/fn, then compute P/R/F1 from the sums) across
 * many MissingDocMetrics instances — e.g. one instance per repeat, across
 * every case in a run. Micro-averaging is used instead of averaging the
 * per-instance precision/recall so that instances with zero expected docs
 * (which vacuously score 1.0) don't disproportionately inflate the overall
 * number when most cases have few or no missing docs.
 */
export function aggregateMissingDocMetrics(instances: MissingDocMetrics[]): MissingDocAggregate {
  const tp = instances.reduce((sum, m) => sum + m.truePositives.length, 0);
  const fp = instances.reduce((sum, m) => sum + m.falsePositives.length, 0);
  const fn = instances.reduce((sum, m) => sum + m.falseNegatives.length, 0);

  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);

  return {
    instances: instances.length,
    truePositiveCount: tp,
    falsePositiveCount: fp,
    falseNegativeCount: fn,
    precision,
    recall,
    f1,
  };
}

// ---------------------------------------------------------------------------
// Production-validation success rate
//
// Fraction of repeats whose raw Anthropic response survived the production
// validateAndNormalize() path (lib/ai/reviewer.ts) without throwing. This is
// NOT a measure of raw model-output "schema validity" — validateAndNormalize()
// silently drops malformed entries from the issues/missingDocs arrays rather
// than failing, so a response with a garbled issues array but a valid
// verdict/summary still counts as a success here. Read this as "did the
// production pipeline accept this response," not "was the raw JSON
// well-formed." See the Phase 2 note in evals/README.md for a possible future
// raw-vs-normalized field-loss metric that would measure the latter.
// ---------------------------------------------------------------------------

export function computeValidationSuccessRate(results: { validationSucceeded: boolean }[]): number {
  if (results.length === 0) return 0;
  const validCount = results.filter((r) => r.validationSucceeded).length;
  return validCount / results.length;
}

// ---------------------------------------------------------------------------
// Shared pairwise-agreement shape
//
// Used by every "compare every pair of valid repeats of the same case"
// metric below (issue-level, verdict-only, missing-doc-set). All three
// report a pair count, an agreement-pair count, a rate (null when there
// weren't enough repeats to form a pair), and an insufficientData flag —
// null is used deliberately instead of defaulting to 0%/100% so "nothing to
// compare" can never be misread as "perfect agreement" or "total
// disagreement".
// ---------------------------------------------------------------------------

export type PairwiseAgreementResult = {
  pairs: number;
  agreementPairs: number;
  /** agreementPairs / pairs; null when fewer than 2 valid repeats exist (nothing to compare — NOT the same as perfect agreement) */
  agreementRate: number | null;
  /** true when fewer than 2 valid repeats were available to compare */
  insufficientData: boolean;
};

const INSUFFICIENT_PAIRWISE_RESULT: PairwiseAgreementResult = {
  pairs: 0,
  agreementPairs: 0,
  agreementRate: null,
  insufficientData: true,
};

/**
 * Micro-aggregates several PairwiseAgreementResults (e.g. one per case in a
 * run) into a single run-level result by summing pairs/agreementPairs, NOT
 * by averaging each case's rate. Cases with insufficientData contribute 0
 * pairs and are therefore naturally excluded from the sum. Returns
 * insufficientData when NO case in the run had >= 2 valid repeats to compare.
 */
export function aggregatePairwiseAgreement(results: PairwiseAgreementResult[]): PairwiseAgreementResult {
  const pairs = results.reduce((sum, r) => sum + r.pairs, 0);
  const agreementPairs = results.reduce((sum, r) => sum + r.agreementPairs, 0);
  if (pairs === 0) return { ...INSUFFICIENT_PAIRWISE_RESULT };
  return { pairs, agreementPairs, agreementRate: agreementPairs / pairs, insufficientData: false };
}

// ---------------------------------------------------------------------------
// Issue-level consistency (formerly "cross-run consistency" / computeConsistency)
//
// Pairwise agreement across N repeats of the SAME case (identical inputs,
// same model/prompt/temperature=0). Only schema-valid repeats are compared —
// a malformed repeat is a schema-validity failure, not a consistency
// failure, and is excluded here rather than counted as a disagreement.
//
// Two repeats "agree" when:
//   1. verdicts are exactly equal, AND
//   2. computeDelta(a, b).hasChanges is false — i.e. the SAME delta
//      comparator production uses for the revision-compare UI finds no
//      resolved/introduced issues and no added/resolved missing docs
//      between the two outputs.
//
// This is a STRUCTURAL agreement measure that reuses computeDelta's existing
// category-family + description-token-overlap matching. It does NOT claim
// deeper semantic equivalence than that matcher already provides — e.g. two
// issues describing the same real-world defect but sharing fewer than the
// matcher's token-overlap threshold, in different categories, are counted as
// a disagreement even though a human reviewer might consider them identical.
// Read this metric as "the production delta view would show no diff between
// these two repeats," not as "a human would say these are the same."
//
// This is one of FOUR distinct, independently-computed consistency signals
// (see evals/README.md). It is the only one of the four that considers the
// full output (verdict + issues + missing docs) rather than a single facet
// of it — do not conflate it with computeVerdictPairwiseConsistency() or
// computeMissingDocSetConsistency() below, which are narrower and can (and
// do) disagree with this one on the same repeat data.
// ---------------------------------------------------------------------------

export type IssueLevelConsistencyInput = {
  verdict: ReviewVerdict;
  issues: DeltaIssue[];
  missingDocs: string[];
};

export type IssueLevelConsistencyResult = PairwiseAgreementResult;

export function computeIssueLevelConsistency(
  repeats: IssueLevelConsistencyInput[]
): IssueLevelConsistencyResult {
  if (repeats.length < 2) {
    return { ...INSUFFICIENT_PAIRWISE_RESULT };
  }

  let pairs = 0;
  let agreementPairs = 0;

  for (let i = 0; i < repeats.length; i++) {
    for (let j = i + 1; j < repeats.length; j++) {
      pairs++;
      const a = repeats[i];
      const b = repeats[j];
      const verdictsMatch = a.verdict === b.verdict;
      const delta = computeDelta(
        { issues: a.issues, missingDocs: a.missingDocs },
        { issues: b.issues, missingDocs: b.missingDocs }
      );
      if (verdictsMatch && !delta.hasChanges) agreementPairs++;
    }
  }

  return { pairs, agreementPairs, agreementRate: agreementPairs / pairs, insufficientData: false };
}

// ---------------------------------------------------------------------------
// Verdict pairwise consistency
//
// Narrower than issue-level consistency above: compares ONLY the `verdict`
// field between every pair of valid repeats of a case — exact ReviewVerdict
// enum match, no fuzzy matching, and no consideration of issues/missingDocs
// at all. A case can score high here while scoring low on issue-level
// consistency (verdicts stable, issue wording/detection noisy) or vice versa
// in principle — the two are intentionally decomposed rather than blended.
// ---------------------------------------------------------------------------

export type VerdictPairwiseConsistencyInput = {
  verdict: ReviewVerdict;
};

export type VerdictPairwiseConsistencyResult = PairwiseAgreementResult;

export function computeVerdictPairwiseConsistency(
  repeats: VerdictPairwiseConsistencyInput[]
): VerdictPairwiseConsistencyResult {
  if (repeats.length < 2) {
    return { ...INSUFFICIENT_PAIRWISE_RESULT };
  }

  let pairs = 0;
  let agreementPairs = 0;

  for (let i = 0; i < repeats.length; i++) {
    for (let j = i + 1; j < repeats.length; j++) {
      pairs++;
      if (repeats[i].verdict === repeats[j].verdict) agreementPairs++;
    }
  }

  return { pairs, agreementPairs, agreementRate: agreementPairs / pairs, insufficientData: false };
}

// ---------------------------------------------------------------------------
// Missing-doc exact-set consistency
//
// Narrower than issue-level consistency: compares ONLY the canonicalized
// `missingDocs` SET between every pair of valid repeats of a case — same
// canonicalizeMissingDocs() production/the harness already uses for the
// precision/recall metric above, so phrasing variance already collapsed by
// that function (e.g. a parenthetical suffix) is not counted as a
// disagreement. Agreement requires exact set equality (same elements,
// order-independent) — no partial credit for overlapping-but-not-identical
// sets.
// ---------------------------------------------------------------------------

export type MissingDocSetConsistencyInput = {
  missingDocs: string[];
};

export type MissingDocSetConsistencyResult = PairwiseAgreementResult;

function setsEqual(a: Set<string>, b: Set<string>): boolean {
  if (a.size !== b.size) return false;
  for (const v of a) {
    if (!b.has(v)) return false;
  }
  return true;
}

export function computeMissingDocSetConsistency(
  repeats: MissingDocSetConsistencyInput[],
  requiredDocuments: string[]
): MissingDocSetConsistencyResult {
  if (repeats.length < 2) {
    return { ...INSUFFICIENT_PAIRWISE_RESULT };
  }

  const sets = repeats.map((r) => canonicalSet(r.missingDocs, requiredDocuments));

  let pairs = 0;
  let agreementPairs = 0;

  for (let i = 0; i < sets.length; i++) {
    for (let j = i + 1; j < sets.length; j++) {
      pairs++;
      if (setsEqual(sets[i], sets[j])) agreementPairs++;
    }
  }

  return { pairs, agreementPairs, agreementRate: agreementPairs / pairs, insufficientData: false };
}

// ---------------------------------------------------------------------------
// Verdict/severity semantic consistency
//
// NOT pairwise — this checks each valid repeat's OWN internal consistency
// against the production verdict/severity mapping documented in
// buildSystemPrompt() (lib/ai/reviewer.ts, "Verdict logic (apply strictly)"),
// current as of prompt v5:
//   - any CRITICAL severity issue  => verdict must be LIKELY_REJECT
//   - else any MAJOR severity issue => verdict must be CONDITIONAL
//   - else (no MAJOR/CRITICAL)      => verdict must be LIKELY_APPROVE
//
// A repeat is "consistent" when its own returned verdict matches what its
// own issues' severities imply under that mapping. This mapping must be
// re-derived from the prompt if the prompt's severity semantics ever change
// — see evals/README.md.
// ---------------------------------------------------------------------------

export type VerdictSeverityIssueInput = {
  severity: IssueSeverity;
};

export type VerdictSeverityInput = {
  /** The repeat's actual index within its case's repeat set — carried through so failures can be traced back to a specific case + repeat. */
  repeatIndex: number;
  verdict: ReviewVerdict;
  issues: VerdictSeverityIssueInput[];
};

export type VerdictSeverityFailure = {
  repeatIndex: number;
  verdict: ReviewVerdict;
  /** What the production verdict/severity mapping says this repeat's verdict should have been, given its own issues */
  impliedVerdict: ReviewVerdict;
};

export type VerdictSeverityConsistencyResult = {
  total: number;
  consistentCount: number;
  /** consistentCount / total; null when total === 0 (no valid repeats to check) */
  consistentRate: number | null;
  failures: VerdictSeverityFailure[];
};

/** The production verdict/severity mapping, derived from buildSystemPrompt()'s "Verdict logic (apply strictly)" section — see the header comment above. */
export function impliedVerdictFromSeverities(issues: VerdictSeverityIssueInput[]): ReviewVerdict {
  if (issues.some((i) => i.severity === "CRITICAL")) return "LIKELY_REJECT";
  if (issues.some((i) => i.severity === "MAJOR")) return "CONDITIONAL";
  return "LIKELY_APPROVE";
}

export function computeVerdictSeverityConsistency(
  repeats: VerdictSeverityInput[]
): VerdictSeverityConsistencyResult {
  if (repeats.length === 0) {
    return { total: 0, consistentCount: 0, consistentRate: null, failures: [] };
  }

  const failures: VerdictSeverityFailure[] = [];
  let consistentCount = 0;

  for (const r of repeats) {
    const impliedVerdict = impliedVerdictFromSeverities(r.issues);
    if (impliedVerdict === r.verdict) {
      consistentCount++;
    } else {
      failures.push({ repeatIndex: r.repeatIndex, verdict: r.verdict, impliedVerdict });
    }
  }

  return {
    total: repeats.length,
    consistentCount,
    consistentRate: consistentCount / repeats.length,
    failures,
  };
}

export type VerdictSeverityAggregate = {
  total: number;
  consistentCount: number;
  consistentRate: number | null;
};

/** Sums per-case VerdictSeverityConsistencyResults into a single run-level total/rate. */
export function aggregateVerdictSeverityConsistency(
  results: VerdictSeverityConsistencyResult[]
): VerdictSeverityAggregate {
  const total = results.reduce((sum, r) => sum + r.total, 0);
  const consistentCount = results.reduce((sum, r) => sum + r.consistentCount, 0);
  return { total, consistentCount, consistentRate: total === 0 ? null : consistentCount / total };
}
