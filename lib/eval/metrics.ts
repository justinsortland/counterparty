import type { IssueSeverity, ReviewVerdict } from "@prisma/client";
import { canonicalizeMissingDocs } from "../ai/document-coverage";
import { computeDelta, type DeltaIssue } from "../ai/review-delta";
import type { EvidenceItem, IssueRemediation, RemediationActionType } from "../ai/reviewer";
import { RULE_PACKS } from "../rules/select-pack";
import type { LegalEffect } from "../rules/types";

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
// Shared issue-matching helper
//
// Greedy left-to-right one-to-one pairing that reuses computeDelta() as a
// single-pair match predicate — the same category-family +
// description-token-overlap matcher issueHasMatchIn() (lib/ai/review-delta.ts)
// uses internally, just probed one candidate at a time so the SPECIFIC
// matching counterpart can be recovered (issueHasMatchIn() only reports THAT
// a match exists somewhere in a list, not WHICH element it is). Each issue
// in `b` is consumed by at most one match — matched candidates are spliced
// out of the remaining pool, so no issue is ever double-matched.
//
// Generic over any DeltaIssue-shaped type so both computeEvidenceConsistency
// (needs to know WHICH issue matched, to compare evidenceRefs) and the
// matched-issue overlap metrics below (needs only HOW MANY issues matched)
// share this exact same matching logic rather than each re-implementing the
// greedy-matching loop.
// ---------------------------------------------------------------------------

function matchIssuePairs<T extends DeltaIssue>(a: T[], b: T[]): { a: T; b: T }[] {
  const remaining = [...b];
  const pairs: { a: T; b: T }[] = [];
  for (const ai of a) {
    const idx = remaining.findIndex(
      (bj) => !computeDelta({ issues: [ai], missingDocs: [] }, { issues: [bj], missingDocs: [] }).hasChanges
    );
    if (idx !== -1) {
      pairs.push({ a: ai, b: remaining[idx] });
      remaining.splice(idx, 1);
    }
  }
  return pairs;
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
// Matched-issue overlap (partial-credit) metrics
//
// computeIssueLevelConsistency() above is intentionally all-or-nothing per
// pair: two repeats "agree" only if EVERY issue on each side finds a match
// on the other side (via matchIssuePairs()/computeDelta()) AND verdicts
// match exactly. One unmatched issue anywhere fails the whole pair — zero
// partial credit. That is a deliberate design choice for that metric and is
// NOT changed here.
//
// The two metrics below are a complementary, NOT a replacement, signal: for
// the SAME set of valid repeat-pairs computeIssueLevelConsistency() already
// evaluates, they quantify HOW MUCH issue-set overlap existed between the
// two repeats, using the exact same matchIssuePairs()/computeDelta() matcher
// — rather than collapsing any partial overlap to a single pass/fail bit.
// Read them side by side with issueLevelConsistency, never as a substitute
// for it: a run can show issueLevelConsistency collapsing toward 0% while
// matched-issue F1/Jaccard stay comparatively high, when repeats mostly
// agree on individual issues but rarely agree on the ENTIRE issue set.
//
// Both-empty (zero issues on both sides of a pair) is scored 1 (trivial full
// agreement) — same convention as missingDocSetConsistency's and
// jaccardSimilarity's empty-vs-empty cases elsewhere in this file.
// One-empty/one-nonempty is NOT special-cased — the formulas below already
// produce 0 in that case (matched = 0, so both numerators are 0).
// ---------------------------------------------------------------------------

/** Count of issues from `a` that found a one-to-one match in `b`, via the shared matchIssuePairs() helper above — the SAME matcher computeIssueLevelConsistency()/computeEvidenceConsistency() already rely on. */
export function computeMatchedIssueCount(a: DeltaIssue[], b: DeltaIssue[]): number {
  return matchIssuePairs(a, b).length;
}

/** 2 * matched / (countA + countB); both-empty -> 1 (see header comment above). matched is one-to-one — see computeMatchedIssueCount(). */
export function computeMatchedIssueF1(a: DeltaIssue[], b: DeltaIssue[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const matched = computeMatchedIssueCount(a, b);
  return (2 * matched) / (a.length + b.length);
}

/** matched / (countA + countB - matched); both-empty -> 1 (see header comment above). Since matched can never exceed min(countA, countB) under one-to-one matching, the denominator is provably > 0 whenever this branch is reached. */
export function computeMatchedIssueJaccard(a: DeltaIssue[], b: DeltaIssue[]): number {
  if (a.length === 0 && b.length === 0) return 1;
  const matched = computeMatchedIssueCount(a, b);
  return matched / (a.length + b.length - matched);
}

export type MatchedIssueOverlapResult = {
  /** Number of valid repeat-pairs evaluated — the SAME pairs computeIssueLevelConsistency() evaluates for this case (same >= 2 valid repeats precondition, same C(n,2) pair count). */
  pairs: number;
  /** Per-pair matched-issue F1 scores, one per repeat-pair, in the same (i,j) iteration order as `pairs`. */
  f1Scores: number[];
  /** Per-pair matched-issue Jaccard scores, one per repeat-pair, in the same iteration order as `f1Scores`. */
  jaccardScores: number[];
  /** Mean of f1Scores; null when pairs === 0 (nothing to compare — NOT the same as perfect agreement). */
  meanMatchedIssueF1: number | null;
  /** Mean of jaccardScores; null when pairs === 0. */
  meanMatchedIssueJaccard: number | null;
};

const INSUFFICIENT_MATCHED_ISSUE_OVERLAP_RESULT: MatchedIssueOverlapResult = {
  pairs: 0,
  f1Scores: [],
  jaccardScores: [],
  meanMatchedIssueF1: null,
  meanMatchedIssueJaccard: null,
};

/**
 * Computes matched-issue F1/Jaccard for every pair of a case's valid
 * repeats — the SAME set of pairs computeIssueLevelConsistency() iterates
 * over. Returns the per-pair scores (not just their mean) so a run-level
 * aggregator can pool every case's individual pair scores into one flat
 * list before averaging — see aggregateMatchedIssueOverlap() below.
 */
export function computeMatchedIssueOverlap(
  repeats: { issues: DeltaIssue[] }[]
): MatchedIssueOverlapResult {
  if (repeats.length < 2) {
    return { ...INSUFFICIENT_MATCHED_ISSUE_OVERLAP_RESULT };
  }

  const f1Scores: number[] = [];
  const jaccardScores: number[] = [];

  for (let i = 0; i < repeats.length; i++) {
    for (let j = i + 1; j < repeats.length; j++) {
      f1Scores.push(computeMatchedIssueF1(repeats[i].issues, repeats[j].issues));
      jaccardScores.push(computeMatchedIssueJaccard(repeats[i].issues, repeats[j].issues));
    }
  }

  return {
    pairs: f1Scores.length,
    f1Scores,
    jaccardScores,
    meanMatchedIssueF1: f1Scores.reduce((a, b) => a + b, 0) / f1Scores.length,
    meanMatchedIssueJaccard: jaccardScores.reduce((a, b) => a + b, 0) / jaccardScores.length,
  };
}

export type MatchedIssueOverlapAggregate = {
  /** Total repeat-pairs pooled across every case. */
  pairs: number;
  /**
   * Mean matched-issue F1, pooled from every case's individual per-pair
   * scores into ONE flat list before averaging (NOT a mean of each case's
   * own mean). This deliberately differs from meanEvidenceConsistencyScore's
   * mean-of-case-means convention below, so this number is directly
   * comparable to a pooled-over-all-pairs computation done across a whole
   * run's raw pair data. null when pairs === 0.
   */
  meanMatchedIssueF1: number | null;
  /** Same pooling convention as meanMatchedIssueF1, applied to Jaccard scores. */
  meanMatchedIssueJaccard: number | null;
};

/** Pools every case's per-pair f1Scores/jaccardScores into one flat list across the whole run and takes a single mean over that pooled list — see MatchedIssueOverlapAggregate's header comment for why this differs from the mean-of-case-means convention used elsewhere in this file (e.g. meanEvidenceConsistencyScore). */
export function aggregateMatchedIssueOverlap(
  results: MatchedIssueOverlapResult[]
): MatchedIssueOverlapAggregate {
  const allF1 = results.flatMap((r) => r.f1Scores);
  const allJaccard = results.flatMap((r) => r.jaccardScores);
  if (allF1.length === 0) {
    return { pairs: 0, meanMatchedIssueF1: null, meanMatchedIssueJaccard: null };
  }
  return {
    pairs: allF1.length,
    meanMatchedIssueF1: allF1.reduce((a, b) => a + b, 0) / allF1.length,
    meanMatchedIssueJaccard: allJaccard.reduce((a, b) => a + b, 0) / allJaccard.length,
  };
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

// ---------------------------------------------------------------------------
// Evidence grounding metrics (Commit 3)
//
// Commit 1 (`b159ac6`, "Add evidence grounding contract") added a hard
// server-side contract to `runReview()`: every issue must carry a non-empty
// `evidenceRefs: string[]`, validated against a deterministic per-call
// evidence catalog — a hallucinated or missing ref fails the WHOLE review
// (throws) rather than being silently dropped. Commit 2 (`fe0b762`, "Persist
// and display review evidence") resolves and persists the referenced
// `EvidenceItem[]` onto each `ReviewIssue`. The metrics below measure that
// contract's observed behavior across eval runs. They do NOT change, relax,
// or re-implement the contract itself — see `lib/ai/reviewer.ts`.
// ---------------------------------------------------------------------------

// --- Evidence coverage -------------------------------------------------------
//
// Fraction of issues (across a case's/run's valid repeats) that carry >= 1
// evidenceRefs. Because validateAndNormalize() already REQUIRES every issue
// to have a non-empty evidenceRefs array as a precondition of the whole
// review surviving validation (see `validateEvidenceRefs()` in
// lib/ai/reviewer.ts), a successfully-returned runReview() result's issues
// should, in practice, always score 100% here. Read this as an
// invariant/regression check on the production contract holding — not as a
// discriminating model-quality signal. A 100% run confirms the guarantee
// held; it says nothing about whether the citations are GOOD citations.

export type EvidenceCoverageResult = {
  totalIssues: number;
  issuesWithEvidence: number;
  /** issuesWithEvidence / totalIssues; null when totalIssues === 0 — no issues means nothing to measure coverage over, deliberately not defaulted to 0% or 100%. */
  coverageRate: number | null;
};

export function computeEvidenceCoverage(issues: { evidenceRefs: string[] }[]): EvidenceCoverageResult {
  const totalIssues = issues.length;
  if (totalIssues === 0) {
    return { totalIssues: 0, issuesWithEvidence: 0, coverageRate: null };
  }
  const issuesWithEvidence = issues.filter((i) => i.evidenceRefs.length > 0).length;
  return { totalIssues, issuesWithEvidence, coverageRate: issuesWithEvidence / totalIssues };
}

/** Micro-aggregates several EvidenceCoverageResults (e.g. one per case) by summing counts and computing the rate from the sums — same convention as aggregateMissingDocMetrics above. */
export function aggregateEvidenceCoverage(results: EvidenceCoverageResult[]): EvidenceCoverageResult {
  const totalIssues = results.reduce((sum, r) => sum + r.totalIssues, 0);
  const issuesWithEvidence = results.reduce((sum, r) => sum + r.issuesWithEvidence, 0);
  if (totalIssues === 0) return { totalIssues: 0, issuesWithEvidence: 0, coverageRate: null };
  return { totalIssues, issuesWithEvidence, coverageRate: issuesWithEvidence / totalIssues };
}

// --- Evidence refs per issue --------------------------------------------------
//
// Purely descriptive: how many evidenceRefs a typical issue carries. This is
// NOT a quality judgment — a higher or lower count is never asserted to be
// "better" anywhere this stat is surfaced.

export type EvidenceRefsPerIssueStats = {
  issueCount: number;
  /** null when issueCount === 0 */
  meanRefsPerIssue: number | null;
  minRefsPerIssue: number | null;
  maxRefsPerIssue: number | null;
};

export function computeEvidenceRefsPerIssue(
  issues: { evidenceRefs: string[] }[]
): EvidenceRefsPerIssueStats {
  if (issues.length === 0) {
    return { issueCount: 0, meanRefsPerIssue: null, minRefsPerIssue: null, maxRefsPerIssue: null };
  }
  const counts = issues.map((i) => i.evidenceRefs.length);
  return {
    issueCount: counts.length,
    meanRefsPerIssue: counts.reduce((a, b) => a + b, 0) / counts.length,
    minRefsPerIssue: Math.min(...counts),
    maxRefsPerIssue: Math.max(...counts),
  };
}

/** Recombines several EvidenceRefsPerIssueStats (e.g. one per case) into a run-level stat: issueCount summed, mean recomputed as the true weighted mean (NOT a mean-of-means), min/max taken across all inputs. Cases with issueCount === 0 contribute nothing. */
export function aggregateEvidenceRefsPerIssue(
  results: EvidenceRefsPerIssueStats[]
): EvidenceRefsPerIssueStats {
  const withData = results.filter((r) => r.issueCount > 0);
  const issueCount = withData.reduce((sum, r) => sum + r.issueCount, 0);
  if (issueCount === 0) {
    return { issueCount: 0, meanRefsPerIssue: null, minRefsPerIssue: null, maxRefsPerIssue: null };
  }
  const weightedSum = withData.reduce((sum, r) => sum + (r.meanRefsPerIssue as number) * r.issueCount, 0);
  return {
    issueCount,
    meanRefsPerIssue: weightedSum / issueCount,
    minRefsPerIssue: Math.min(...withData.map((r) => r.minRefsPerIssue as number)),
    maxRefsPerIssue: Math.max(...withData.map((r) => r.maxRefsPerIssue as number)),
  };
}

// --- Evidence-reference consistency ------------------------------------------
//
// For every pair of a case's valid repeats, reuses the SAME issue-matching
// mechanism computeIssueLevelConsistency() above already relies on —
// computeDelta() from lib/ai/review-delta.ts — to determine which issues in
// one repeat correspond to which issues in the other, then compares each
// matched pair's evidenceRefs as SETS via Jaccard similarity
// (|A ∩ B| / |A ∪ B|). This is a NEW, independent signal alongside
// issueLevelConsistency — not a replacement for it, not merged into it, and
// not guaranteed to agree with it.
//
// Matching mechanism: computeIssueLevelConsistency() only needed to know
// THAT some match existed for an issue anywhere in the opposing list (via
// `issueHasMatchIn()` inside review-delta.ts). Evidence comparison needs to
// know WHICH specific issue matched, so this file probes one candidate pair
// at a time using computeDelta() itself — `computeDelta({issues:[a]},
// {issues:[b]}).hasChanges === false` — which invokes the exact same
// category-family + description-token-overlap matcher `issueHasMatchIn()`
// uses internally, just scoped to a single candidate so the match can be
// recovered without duplicating any of review-delta.ts's matching logic.
// Matching is greedy left-to-right and each repeat's issue is consumed by at
// most one match, so no issue is compared against more than one counterpart,
// and unmatched/unrelated issues are never compared against each other.
//
// Refs are deduped (via Set) before comparing, so ref ORDER and exact
// duplicate refs within one issue's evidenceRefs never affect the score.
// Both-empty is scored 1 (trivial agreement) — the same convention this file
// already uses for missingDocSetConsistency's empty-vs-empty case above.
// Post-Commit-1, a successfully-validated issue can never actually have
// empty evidenceRefs (validateEvidenceRefs() throws first) — this is a
// defensive edge case for malformed/synthetic test input, not an expected
// real-world path.

function dedupedSet(refs: string[]): Set<string> {
  return new Set(refs);
}

/** |A ∩ B| / |A ∪ B| over deduped sets; both-empty → 1 (see header comment above). */
export function jaccardSimilarity(a: string[], b: string[]): number {
  const setA = dedupedSet(a);
  const setB = dedupedSet(b);
  if (setA.size === 0 && setB.size === 0) return 1;
  let intersection = 0;
  for (const v of setA) {
    if (setB.has(v)) intersection++;
  }
  const unionSize = setA.size + setB.size - intersection;
  return intersection / unionSize;
}

type EvidenceIssue = DeltaIssue & { evidenceRefs: string[] };

// matchIssuePairs() is now the shared generic helper defined above (see
// "Shared issue-matching helper") — EvidenceIssue satisfies its `T extends
// DeltaIssue` constraint, so it's reused here as-is, not redefined.

export type EvidenceConsistencyInput = {
  issues: EvidenceIssue[];
};

export type EvidenceConsistencyResult = {
  /** Total matched issue-pairs across every pair of this case's valid repeats whose evidenceRefs were compared. */
  matchedPairs: number;
  /** Mean Jaccard similarity across those matched pairs; null when matchedPairs === 0 — nothing was matched to compare, NOT the same as perfect or zero consistency. */
  meanJaccardSimilarity: number | null;
};

export function computeEvidenceConsistency(repeats: EvidenceConsistencyInput[]): EvidenceConsistencyResult {
  if (repeats.length < 2) {
    return { matchedPairs: 0, meanJaccardSimilarity: null };
  }

  const scores: number[] = [];
  for (let i = 0; i < repeats.length; i++) {
    for (let j = i + 1; j < repeats.length; j++) {
      const pairs = matchIssuePairs(repeats[i].issues, repeats[j].issues);
      for (const { a, b } of pairs) {
        scores.push(jaccardSimilarity(a.evidenceRefs, b.evidenceRefs));
      }
    }
  }

  if (scores.length === 0) {
    return { matchedPairs: 0, meanJaccardSimilarity: null };
  }

  return {
    matchedPairs: scores.length,
    meanJaccardSimilarity: scores.reduce((a, b) => a + b, 0) / scores.length,
  };
}

// --- Grounding-validation failure rate ---------------------------------------
//
// Every throw inside `validateEvidenceRefs()` (lib/ai/reviewer.ts) — the
// sole place the evidence-grounding contract itself can fail a review —
// carries the shared substring "issue evidenceRefs" in its Error message,
// distinct from every OTHER validateAndNormalize() failure message (invalid
// verdict, missing/empty summary, non-object response) and from the
// JSON-extraction error elsewhere in runReview(). That lets the eval harness
// classify an already-recorded `RepeatOutcome`'s error string as
// grounding-specific with a plain substring check on the message the runner
// already captures — WITHOUT any change to runner.ts's error handling or to
// reviewer.ts's error types.
//
// IMPORTANT: because Commit 1's validation is strict-fail (a hallucinated or
// missing ref fails the WHOLE review, never silently drops just that issue),
// this rate is NOT an "invalid reference rate" computed from successful
// results — a successful result can never contain an invalid/missing ref by
// construction (see validateEvidenceRefs()). This measures how often the
// MODEL failed the grounding contract outright (and the review was
// rejected), as a fraction of attempts — not how "clean" a returned review
// is.

const GROUNDING_ERROR_MARKER = "issue evidenceRefs";

/** Whether a captured validateAndNormalize() failure message indicates the evidence-grounding contract specifically (validateEvidenceRefs() in lib/ai/reviewer.ts), as opposed to some other validation failure. See the header comment above. */
export function isGroundingValidationFailure(errorMessage: string): boolean {
  return errorMessage.includes(GROUNDING_ERROR_MARKER);
}

export type GroundingValidationFailureResult = {
  total: number;
  groundingFailureCount: number;
  /** groundingFailureCount / total; null when total === 0 */
  groundingValidationFailureRate: number | null;
};

export function computeGroundingValidationFailureRate(
  repeats: { validationSucceeded: boolean; error?: string }[]
): GroundingValidationFailureResult {
  if (repeats.length === 0) {
    return { total: 0, groundingFailureCount: 0, groundingValidationFailureRate: null };
  }
  const groundingFailureCount = repeats.filter(
    (r) => !r.validationSucceeded && r.error !== undefined && isGroundingValidationFailure(r.error)
  ).length;
  return {
    total: repeats.length,
    groundingFailureCount,
    groundingValidationFailureRate: groundingFailureCount / repeats.length,
  };
}

/** Sums per-case GroundingValidationFailureResults into a run-level total/rate — same convention as aggregateVerdictSeverityConsistency above. */
export function aggregateGroundingValidationFailureRate(
  results: GroundingValidationFailureResult[]
): GroundingValidationFailureResult {
  const total = results.reduce((sum, r) => sum + r.total, 0);
  const groundingFailureCount = results.reduce((sum, r) => sum + r.groundingFailureCount, 0);
  return {
    total,
    groundingFailureCount,
    groundingValidationFailureRate: total === 0 ? null : groundingFailureCount / total,
  };
}

// ---------------------------------------------------------------------------
// Human-reviewed evidence-label precision/recall/F1 (Commit 3)
//
// Distinct from computeEvidenceConsistency() above, which has NO external
// ground truth — it only compares one repeat's evidenceRefs against another
// repeat of the SAME case. This metric instead compares a repeat's ACTUAL
// evidenceRefs against a human-authored, human-REVIEWED acceptable-evidence
// set for a specific expected issue (ExpectedIssueEvidenceLabel — see
// lib/eval/types.ts). It measures whether the model's citations are GOOD
// (ground-truth-supported) citations, not merely present/consistent ones.
//
// Matching: the expected-issue label is a DeltaIssue-shaped stub
// (severity/category/description/codeReference) used SOLELY to find its
// counterpart in a repeat's actual issues, via the SAME matchIssuePairs()/
// computeDelta()-based matcher this file already uses for issue-level
// consistency, evidence consistency, and matched-issue overlap above — no
// new matching logic. A label with no matching issue in a given repeat
// contributes NOTHING for that repeat (not scored as 0 — there was nothing
// to compare).
//
// Gating (the most important property of this metric): ONLY labels with
// labelStatus === "HUMAN_REVIEWED" are ever scored.
// PROVISIONAL_NOT_HUMAN_REVIEWED (or any other non-approved status) labels
// are excluded entirely — structurally absent from every sum/denominator
// below, never counted as zero. As of Commit 3, zero labels anywhere carry
// HUMAN_REVIEWED (candidate labels added this commit are all provisional —
// see evals/README.md), so this metric returns the null/"not measured" shape
// for every case and for the whole run. See the empty-instances branch below
// and its accompanying test.
//
// Two reference sets, not one (follow-up "Refine human evidence labels"
// commit): a label's acceptable-evidence set previously did double duty as
// both precision's AND recall's reference set, which conflated "evidence
// REQUIRED to substantiate this issue" with "evidence that is legitimate
// ADDITIONAL/optional support but not strictly necessary". Precision now
// measures against `acceptableEvidenceIds` (required ∪ optional — citing a
// legitimate optional ID never hurts precision) while recall measures
// against `requiredEvidenceIds` only (missing a required ID always hurts
// recall, even if optional-but-valid evidence was cited instead). See
// computeEvidenceLabelScore() below and ExpectedIssueEvidenceLabel in
// lib/eval/types.ts for the full invariant (requiredEvidenceIds must be a
// subset of acceptableEvidenceIds).
//
// Zero-denominator convention — deliberately DIFFERENT from
// computeMissingDocMetrics()'s vacuous-truth convention above (which
// defaults precision/recall to 1 when nothing was predicted/expected):
// a successfully-validated issue's evidenceRefs can never actually be empty
// (validateEvidenceRefs() in lib/ai/reviewer.ts enforces a non-empty array
// as a precondition of the review surviving validation at all — see that
// function), so "nothing predicted" should not occur for real repeat data.
// If it somehow did (e.g. malformed synthetic test input), defaulting
// precision to 1 would misleadingly read as "correctly cited nothing" when
// the model should have cited something specific — so this instance's
// precision (or recall, if the label's own required/acceptable set is empty
// — a malformed label) is instead left `null` and excluded from the mean,
// per-instance, rather than defaulted to 1 or 0 for the whole run. A
// HUMAN_REVIEWED label with a genuinely empty requiredEvidenceIds is treated
// as malformed under this convention — every approved label produced by this
// commit has at least one required ID (see evals/README.md); no case was
// found where zero required evidence would be a defensible label rather than
// an authoring mistake.
// ---------------------------------------------------------------------------

export type EvidenceLabelIssueStub = DeltaIssue & {
  /** Evidence IDs the human reviewer considers NECESSARY to substantiate this expected issue — recall's reference set. Must be a subset of acceptableEvidenceIds. */
  requiredEvidenceIds: string[];
  /** Evidence IDs considered acceptable support for this expected issue (requiredEvidenceIds plus any legitimate optional/additional IDs) — precision's reference set. */
  acceptableEvidenceIds: string[];
  /**
   * Gates inclusion — only the exact string "HUMAN_REVIEWED" is ever scored.
   * Typed as plain `string` (not the `LabelStatus` union from
   * lib/eval/types.ts) so this leaf file's dependency direction stays
   * unchanged: lib/eval/types.ts imports result types FROM this file, not
   * the reverse. `LabelStatus` is a subtype of `string`, so an actual
   * ExpectedIssueEvidenceLabel is passed here without any conversion.
   */
  labelStatus: string;
};

/**
 * Deduped-set precision/recall/F1 for one (predicted, required, acceptable)
 * evidence-id triple. Exported for direct unit testing of the formula in
 * isolation from matching/gating — see the header comment above for the
 * zero-denominator convention.
 *
 * - precision = |predicted ∩ acceptable| / |predicted| — "of what the model
 *   cited, how much was valid support?" Citing a legitimate optional ID
 *   (acceptable but not required) never lowers this.
 * - recall = |predicted ∩ required| / |required| — "did the model recover
 *   the evidence considered NECESSARY for this issue?" Citing only optional
 *   evidence, without any required ID, scores 0 here even if precision is
 *   high.
 */
export function computeEvidenceLabelScore(
  predicted: string[],
  required: string[],
  acceptable: string[]
): { precision: number | null; recall: number | null; f1: number | null } {
  const predictedSet = dedupedSet(predicted);
  const requiredSet = dedupedSet(required);
  const acceptableSet = dedupedSet(acceptable);

  let acceptableIntersection = 0;
  for (const v of predictedSet) {
    if (acceptableSet.has(v)) acceptableIntersection++;
  }
  let requiredIntersection = 0;
  for (const v of predictedSet) {
    if (requiredSet.has(v)) requiredIntersection++;
  }

  const precision = predictedSet.size === 0 ? null : acceptableIntersection / predictedSet.size;
  const recall = requiredSet.size === 0 ? null : requiredIntersection / requiredSet.size;
  const f1 =
    precision === null || recall === null
      ? null
      : precision + recall === 0
        ? 0
        : (2 * precision * recall) / (precision + recall);

  return { precision, recall, f1 };
}

export type EvidenceLabelGroundingResult = {
  /** Count of DISTINCT HUMAN_REVIEWED labels that found >= 1 matched actual issue across the evaluated repeats — i.e. contributed at least one instance. Provisional labels, and approved labels with no matched repeat, are never counted here. */
  labeledIssuesEvaluated: number;
  /** Total scored (label × matched valid repeat) instances. */
  instances: number;
  /** Non-null per-instance precision scores — retained (not just the mean) so a run-level aggregator can pool every case's raw scores into one flat list, same as MatchedIssueOverlapResult's f1Scores/jaccardScores above. */
  precisionScores: number[];
  recallScores: number[];
  f1Scores: number[];
  /** Mean of precisionScores; null when instances === 0 — nothing was measured (NOT the same as a perfect or zero score). */
  meanPrecision: number | null;
  meanRecall: number | null;
  meanF1: number | null;
};

const EMPTY_EVIDENCE_LABEL_GROUNDING_RESULT: EvidenceLabelGroundingResult = {
  labeledIssuesEvaluated: 0,
  instances: 0,
  precisionScores: [],
  recallScores: [],
  f1Scores: [],
  meanPrecision: null,
  meanRecall: null,
  meanF1: null,
};

/**
 * Computes human-reviewed evidence-label precision/recall/F1 for one case.
 * `labels` is that case's full `expected.issueEvidence` array (including any
 * provisional ones — filtering happens inside this function, not by the
 * caller) and `repeats` is that case's valid (production-validation-
 * successful) repeats. See the header comment above for gating, matching,
 * and the zero-denominator convention.
 */
export function computeEvidenceLabelGrounding(
  labels: EvidenceLabelIssueStub[],
  repeats: { issues: (DeltaIssue & { evidenceRefs: string[] })[] }[]
): EvidenceLabelGroundingResult {
  const approvedLabels = labels.filter((l) => l.labelStatus === "HUMAN_REVIEWED");

  let instances = 0;
  let labeledIssuesEvaluated = 0;
  const precisionScores: number[] = [];
  const recallScores: number[] = [];
  const f1Scores: number[] = [];

  for (const label of approvedLabels) {
    let matchedAtLeastOnce = false;
    // matchIssuePairs() is a single-type-param generic (T extends DeltaIssue,
    // matched against itself) — reused here UNCHANGED, not modified. `label`
    // (EvidenceLabelIssueStub) no longer structurally matches a repeat
    // issue's `DeltaIssue & { evidenceRefs: string[] }` shape now that the
    // evidence fields are named requiredEvidenceIds/acceptableEvidenceIds
    // instead of evidenceRefs, so a same-shaped matching stub (evidenceRefs
    // value is never read by the matcher — see review-delta.ts's
    // issueHasMatchIn()) is built here to keep both sides of the call the
    // same type, rather than touching matchIssuePairs()'s signature.
    const labelStub: DeltaIssue & { evidenceRefs: string[] } = {
      severity: label.severity,
      category: label.category,
      description: label.description,
      codeReference: label.codeReference,
      evidenceRefs: [],
    };
    for (const repeat of repeats) {
      const pairs = matchIssuePairs([labelStub], repeat.issues);
      if (pairs.length === 0) continue;
      matchedAtLeastOnce = true;
      instances++;
      const score = computeEvidenceLabelScore(
        pairs[0].b.evidenceRefs,
        label.requiredEvidenceIds,
        label.acceptableEvidenceIds
      );
      if (score.precision !== null) precisionScores.push(score.precision);
      if (score.recall !== null) recallScores.push(score.recall);
      if (score.f1 !== null) f1Scores.push(score.f1);
    }
    if (matchedAtLeastOnce) labeledIssuesEvaluated++;
  }

  if (instances === 0) {
    return { ...EMPTY_EVIDENCE_LABEL_GROUNDING_RESULT };
  }

  return {
    labeledIssuesEvaluated,
    instances,
    precisionScores,
    recallScores,
    f1Scores,
    meanPrecision:
      precisionScores.length === 0 ? null : precisionScores.reduce((a, b) => a + b, 0) / precisionScores.length,
    meanRecall: recallScores.length === 0 ? null : recallScores.reduce((a, b) => a + b, 0) / recallScores.length,
    meanF1: f1Scores.length === 0 ? null : f1Scores.reduce((a, b) => a + b, 0) / f1Scores.length,
  };
}

export type EvidenceLabelGroundingAggregate = {
  instances: number;
  labeledIssuesEvaluated: number;
  /** Number of cases that contributed >= 1 scored instance to this aggregate. */
  casesContributing: number;
  meanPrecision: number | null;
  meanRecall: number | null;
  meanF1: number | null;
};

/** Pools every case's raw precisionScores/recallScores/f1Scores into ONE flat list across the whole run and takes a single mean over each — same pooling convention as aggregateMatchedIssueOverlap() above, NOT a mean of per-case means. */
export function aggregateEvidenceLabelGrounding(
  results: EvidenceLabelGroundingResult[]
): EvidenceLabelGroundingAggregate {
  const casesContributing = results.filter((r) => r.instances > 0).length;
  const instances = results.reduce((sum, r) => sum + r.instances, 0);
  const labeledIssuesEvaluated = results.reduce((sum, r) => sum + r.labeledIssuesEvaluated, 0);
  const allPrecision = results.flatMap((r) => r.precisionScores);
  const allRecall = results.flatMap((r) => r.recallScores);
  const allF1 = results.flatMap((r) => r.f1Scores);

  return {
    instances,
    labeledIssuesEvaluated,
    casesContributing,
    meanPrecision: allPrecision.length === 0 ? null : allPrecision.reduce((a, b) => a + b, 0) / allPrecision.length,
    meanRecall: allRecall.length === 0 ? null : allRecall.reduce((a, b) => a + b, 0) / allRecall.length,
    meanF1: allF1.length === 0 ? null : allF1.reduce((a, b) => a + b, 0) / allF1.length,
  };
}

// ---------------------------------------------------------------------------
// Remediation metrics (structured issue remediation eval instrumentation —
// "remediation calibration + eval instrumentation" commit)
//
// `e2842ea` ("Add structured issue remediation") added `ParsedIssue.remediation:
// IssueRemediation | null` to `lib/ai/reviewer.ts`: an optional, strictly
// typed `{ actionType, action, target? }` next-step instruction per issue,
// with a small five-value `actionType` taxonomy. `bfa2b03` tightened
// `UPLOAD_DOCUMENT.target` validation to the exact currently-missing-document
// set. The metrics below observe that CONTRACT's behavior across eval runs —
// they do NOT change, relax, coerce, or re-implement remediation validation
// itself (still entirely `lib/ai/reviewer.ts`'s job). Deliberately structural/
// mechanical, never a natural-language "does this read well" judgment: no
// metric here scores the free-form `action` prose, and no raw remediation
// text is ever included in these metrics' own output (see `evals/README.md`
// "Remediation metrics" and `lib/eval/format.ts`).
// ---------------------------------------------------------------------------

// --- Remediation coverage ----------------------------------------------------
//
// Fraction of issues (across a case's/run's valid repeats) that carry a
// non-null `remediation`. `NO_ACTION` is a valid, structurally-complete
// `IssueRemediation` value (not a sentinel for "no remediation") and counts
// as PRESENT here — only an actual `null`/absent `remediation` counts as
// absence. This is NOT a pass/fail quality bar: some issue classes may
// legitimately have null remediation (see `lib/ai/reviewer.ts`'s
// `validateRemediation()` doc comment), so 100% coverage is not asserted to
// be required anywhere this metric is read.

export type RemediationCoverageResult = {
  totalIssues: number;
  issuesWithRemediation: number;
  /** issuesWithRemediation / totalIssues; null when totalIssues === 0 — nothing to measure coverage over, deliberately not defaulted to 0%/100% (same convention as computeEvidenceCoverage above). */
  coverageRate: number | null;
};

export function computeRemediationCoverage(
  issues: { remediation?: IssueRemediation | null }[]
): RemediationCoverageResult {
  const totalIssues = issues.length;
  if (totalIssues === 0) {
    return { totalIssues: 0, issuesWithRemediation: 0, coverageRate: null };
  }
  const issuesWithRemediation = issues.filter(
    (i) => i.remediation !== null && i.remediation !== undefined
  ).length;
  return { totalIssues, issuesWithRemediation, coverageRate: issuesWithRemediation / totalIssues };
}

/** Micro-aggregates several RemediationCoverageResults (e.g. one per case) by summing counts and computing the rate from the sums — same convention as aggregateEvidenceCoverage above. */
export function aggregateRemediationCoverage(
  results: RemediationCoverageResult[]
): RemediationCoverageResult {
  const totalIssues = results.reduce((sum, r) => sum + r.totalIssues, 0);
  const issuesWithRemediation = results.reduce((sum, r) => sum + r.issuesWithRemediation, 0);
  if (totalIssues === 0) return { totalIssues: 0, issuesWithRemediation: 0, coverageRate: null };
  return { totalIssues, issuesWithRemediation, coverageRate: issuesWithRemediation / totalIssues };
}

// --- Action-type distribution -------------------------------------------------
//
// Diagnostic only, never pass/fail: counts/rates for each of the five
// RemediationActionType values plus a sixth "NULL" bucket for an issue with
// no remediation at all. A compact single-object distribution (rather than
// five separate top-level metrics) to match the multi-category-breakdown
// style `ConfusionMatrix`/evidence-label aggregation already use elsewhere in
// this file.

export type RemediationDistributionKey = RemediationActionType | "NULL";

const REMEDIATION_DISTRIBUTION_KEYS: RemediationDistributionKey[] = [
  "UPLOAD_DOCUMENT",
  "REVISE_DOCUMENT",
  "PROVIDE_INFORMATION",
  "RESOLVE_WITH_AHJ",
  "NO_ACTION",
  "NULL",
];

export type RemediationActionTypeDistribution = {
  total: number;
  counts: Record<RemediationDistributionKey, number>;
  /** counts[key] / total for each key; every value null when total === 0 (nothing to distribute over) rather than defaulted to 0. */
  rates: Record<RemediationDistributionKey, number | null>;
};

function emptyDistributionCounts(): Record<RemediationDistributionKey, number> {
  return Object.fromEntries(REMEDIATION_DISTRIBUTION_KEYS.map((k) => [k, 0])) as Record<
    RemediationDistributionKey,
    number
  >;
}

function remediationDistributionKey(r: IssueRemediation | null | undefined): RemediationDistributionKey {
  return r ? r.actionType : "NULL";
}

function ratesFromCounts(
  counts: Record<RemediationDistributionKey, number>,
  total: number
): Record<RemediationDistributionKey, number | null> {
  return Object.fromEntries(
    REMEDIATION_DISTRIBUTION_KEYS.map((k) => [k, total === 0 ? null : counts[k] / total])
  ) as Record<RemediationDistributionKey, number | null>;
}

export function computeRemediationActionTypeDistribution(
  issues: { remediation?: IssueRemediation | null }[]
): RemediationActionTypeDistribution {
  const counts = emptyDistributionCounts();
  for (const i of issues) {
    counts[remediationDistributionKey(i.remediation)] += 1;
  }
  const total = issues.length;
  return { total, counts, rates: ratesFromCounts(counts, total) };
}

/** Sums per-case distributions into a run-level distribution — same micro-aggregation convention as aggregateRemediationCoverage above. */
export function aggregateRemediationActionTypeDistribution(
  results: RemediationActionTypeDistribution[]
): RemediationActionTypeDistribution {
  const counts = emptyDistributionCounts();
  for (const r of results) {
    for (const k of REMEDIATION_DISTRIBUTION_KEYS) {
      counts[k] += r.counts[k];
    }
  }
  const total = results.reduce((sum, r) => sum + r.total, 0);
  return { total, counts, rates: ratesFromCounts(counts, total) };
}

// --- Missing-document remediation alignment -----------------------------------
//
// "Missing-document issue" is determined MECHANICALLY here, never from issue
// prose or from a human-authored expected label: an issue counts if its
// resolved evidence (`ParsedIssue.evidence` — `EvidenceItem[]`, populated by
// `runReview()`) cites >= 1 `DOCUMENT_REQUIREMENT` item whose `label` is in
// `uncoveredDocLabels` — the SAME `computeCoverage(requiredDocuments,
// artifacts).uncovered` computation `lib/ai/reviewer.ts`'s
// `validateRemediation()` already uses (via `runReview()`'s
// `validDocumentTargets`) to decide which documents are CURRENTLY missing for
// that call, and to validate `UPLOAD_DOCUMENT.target` against (see
// `bfa2b03`). Reusing this exact set — rather than a human missing-doc label
// or a second "is this doc missing" definition — keeps the metric mechanical
// and keeps it aligned with what the model was actually told/validated
// against for that specific call.

type RemediationEvidenceIssue = {
  evidence?: EvidenceItem[];
  remediation?: IssueRemediation | null;
};

/** True when `issue`'s resolved evidence cites >= 1 DOCUMENT_REQUIREMENT item whose label is in `uncoveredDocLabels` — the mechanical "this issue is about a currently-missing document" signal both alignment metrics below share. */
export function isMissingDocumentIssue(
  issue: RemediationEvidenceIssue,
  uncoveredDocLabels: ReadonlySet<string>
): boolean {
  return (issue.evidence ?? []).some(
    (item) => item.type === "DOCUMENT_REQUIREMENT" && uncoveredDocLabels.has(item.label)
  );
}

export type MissingDocRemediationAlignmentResult = {
  /** Missing-document issues (per isMissingDocumentIssue()) considered — the denominator for actionTypeAccuracy. */
  scoreableIssues: number;
  /** Of those, how many had remediation.actionType === "UPLOAD_DOCUMENT". A null remediation, or any other actionType, does not count here. */
  correctActionType: number;
  /** correctActionType / scoreableIssues; null when scoreableIssues === 0. */
  actionTypeAccuracy: number | null;
  /** Of the scoreable issues with actionType === "UPLOAD_DOCUMENT", how many additionally carried a non-null target — the denominator for targetAccuracy. An UPLOAD_DOCUMENT remediation with no target is excluded from targetAccuracy entirely (not counted as wrong), per the ticket's "among scoreable UPLOAD_DOCUMENT remediations WITH a target" scope. */
  targetScoreable: number;
  /** Of targetScoreable, how many had a target matching the label of one of THIS issue's own cited (currently-missing) DOCUMENT_REQUIREMENT items — i.e. the target names the SAME missing document the issue is actually about, not merely some other currently-missing document (which lib/ai/reviewer.ts's own target validation already guarantees on its own). */
  correctTarget: number;
  /** correctTarget / targetScoreable; null when targetScoreable === 0. */
  targetAccuracy: number | null;
};

export function computeMissingDocRemediationAlignment(
  issues: RemediationEvidenceIssue[],
  uncoveredDocLabels: ReadonlySet<string>
): MissingDocRemediationAlignmentResult {
  const missingDocIssues = issues.filter((i) => isMissingDocumentIssue(i, uncoveredDocLabels));
  const scoreableIssues = missingDocIssues.length;

  const correctActionType = missingDocIssues.filter(
    (i) => i.remediation?.actionType === "UPLOAD_DOCUMENT"
  ).length;

  const uploadIssuesWithTarget = missingDocIssues.filter(
    (i) => i.remediation?.actionType === "UPLOAD_DOCUMENT" && !!i.remediation.target
  );
  const targetScoreable = uploadIssuesWithTarget.length;

  const correctTarget = uploadIssuesWithTarget.filter((i) => {
    const citedMissingDocLabels = (i.evidence ?? [])
      .filter((item) => item.type === "DOCUMENT_REQUIREMENT" && uncoveredDocLabels.has(item.label))
      .map((item) => item.label);
    return citedMissingDocLabels.includes(i.remediation!.target as string);
  }).length;

  return {
    scoreableIssues,
    correctActionType,
    actionTypeAccuracy: scoreableIssues === 0 ? null : correctActionType / scoreableIssues,
    targetScoreable,
    correctTarget,
    targetAccuracy: targetScoreable === 0 ? null : correctTarget / targetScoreable,
  };
}

/** Micro-aggregates several MissingDocRemediationAlignmentResults (e.g. one per case) by summing counts and computing rates from the sums — same convention as aggregateEvidenceCoverage above. */
export function aggregateMissingDocRemediationAlignment(
  results: MissingDocRemediationAlignmentResult[]
): MissingDocRemediationAlignmentResult {
  const scoreableIssues = results.reduce((sum, r) => sum + r.scoreableIssues, 0);
  const correctActionType = results.reduce((sum, r) => sum + r.correctActionType, 0);
  const targetScoreable = results.reduce((sum, r) => sum + r.targetScoreable, 0);
  const correctTarget = results.reduce((sum, r) => sum + r.correctTarget, 0);
  return {
    scoreableIssues,
    correctActionType,
    actionTypeAccuracy: scoreableIssues === 0 ? null : correctActionType / scoreableIssues,
    targetScoreable,
    correctTarget,
    targetAccuracy: targetScoreable === 0 ? null : correctTarget / targetScoreable,
  };
}

// --- Jurisdiction-rule legalEffect resolution ---------------------------------
//
// A `JURISDICTION_RULE` evidence item's `id` is the SAME `JurisdictionRule.id`
// `lib/rules/*.ts`'s checked-in rule packs use (see
// `buildJurisdictionRuleItems()` in `lib/ai/reviewer.ts` — `id: rule.id`
// verbatim). `legalEffect` is server-controlled data on that rule record, NOT
// something the model returns or that this metric infers from an evidence
// item's own text — resolving it requires looking the id up against the real
// rule-pack data, never trusting an evidence item's `label`/`value` text as
// if it encoded a verified legal effect.
//
// `LegalEffectResolver` is a plain function type (id -> legalEffect |
// undefined) so `computeJurisdictionRemediationInversion()` below stays
// completely generic — it never imports or references a specific
// jurisdiction, pack, or rule id. `resolveRuleLegalEffect()` is the ONE
// production resolver, built by scanning every checked-in `RulePack` in
// `RULE_PACKS` (`lib/rules/select-pack.ts`) — not scoped to any single
// jurisdiction/profile — so it works for whatever real packs exist today or
// are added later, without this file changing. An id absent from every pack
// (a hallucinated/model-authored id, or a stale id from a removed rule)
// resolves to `undefined` — deliberately never guessed or trusted as some
// default legal effect.

export type LegalEffectResolver = (ruleId: string) => LegalEffect | undefined;

/** The production LegalEffectResolver — resolves a JURISDICTION_RULE evidence item's id against every checked-in rule pack's real `legalEffect`. See the header comment above. */
export function resolveRuleLegalEffect(ruleId: string): LegalEffect | undefined {
  for (const pack of RULE_PACKS) {
    const rule = pack.rules.find((r) => r.id === ruleId);
    if (rule) return rule.legalEffect;
  }
  return undefined;
}

// --- Jurisdiction remediation inversion rate (highest-priority metric) -------
//
// For an issue grounded in an AGENCY_LIMIT (a ceiling on what the agency may
// require) or APPLICANT_ENTITLEMENT (an allowance/protection the applicant is
// owed) JURISDICTION_RULE, `REVISE_DOCUMENT` remediation is a likely
// INVERSION of the rule's actual legal effect — it tells the applicant to
// change their design to satisfy a stricter local requirement or give up a
// protected entitlement, exactly what `buildSystemPrompt()`'s remediation
// guidance instructs the model NOT to do by default (prefer
// `RESOLVE_WITH_AHJ` when the facts support it). This metric measures how
// often that inversion is OBSERVED — it does not prevent, coerce, or
// otherwise change remediation output; see the module-level Commit 2 note in
// `lib/ai/reviewer.ts` and the ticket for this commit: no deterministic
// post-processing coercion is introduced here or anywhere else.
//
// Mixed-legalEffect policy (deliberately simple — see ticket's "Mixed
// legalEffect behavior"): if an issue cites MULTIPLE JURISDICTION_RULE items
// with different legalEffects, citing ANY AGENCY_LIMIT/APPLICANT_ENTITLEMENT
// rule is enough to put the issue in the denominator — a conservative "don't
// miss a potential inversion" policy, not a legal rule-composition engine.
// Requiring ALL cited rules to agree would let one AGENCY_LIMIT/
// APPLICANT_ENTITLEMENT citation hide behind an unrelated co-cited
// PROJECT_REQUIREMENT/PROCEDURAL_PROTECTION rule on the same issue.

const INVERSION_TRIGGER_EFFECTS = new Set<LegalEffect>(["AGENCY_LIMIT", "APPLICANT_ENTITLEMENT"]);

/** True when `issue` cites >= 1 JURISDICTION_RULE evidence item whose id resolves (via `resolveLegalEffect`) to AGENCY_LIMIT or APPLICANT_ENTITLEMENT. An id the resolver doesn't recognize resolves to `undefined` and is never treated as a trigger — see the resolver header comment above. */
function citesInversionTriggerRule(
  issue: RemediationEvidenceIssue,
  resolveLegalEffect: LegalEffectResolver
): boolean {
  return (issue.evidence ?? []).some((item) => {
    if (item.type !== "JURISDICTION_RULE") return false;
    const effect = resolveLegalEffect(item.id);
    return effect !== undefined && INVERSION_TRIGGER_EFFECTS.has(effect);
  });
}

export type JurisdictionRemediationInversionResult = {
  /** Issues citing >= 1 AGENCY_LIMIT/APPLICANT_ENTITLEMENT jurisdiction rule WITH non-null remediation — the denominator. An issue citing such a rule but with null remediation is excluded entirely (nothing to classify as inverted or not), not counted as 0. */
  scoreableIssues: number;
  /** Of those, how many had remediation.actionType === "REVISE_DOCUMENT" — a potential inversion. */
  inversions: number;
  /** inversions / scoreableIssues; null when scoreableIssues === 0. LOWER IS BETTER. Diagnostic only — never a CI/pass-fail threshold, never used to coerce or reject a review. */
  jurisdictionRemediationInversionRate: number | null;
  /** Diagnostic only (not asserted to be 100% — PROVIDE_INFORMATION/NO_ACTION can be legitimate too): of the SAME scoreable issues, how many chose RESOLVE_WITH_AHJ. */
  resolveWithAhjCount: number;
  resolveWithAhjRate: number | null;
};

export function computeJurisdictionRemediationInversion(
  issues: RemediationEvidenceIssue[],
  resolveLegalEffect: LegalEffectResolver
): JurisdictionRemediationInversionResult {
  const triggerIssues = issues.filter((i) => citesInversionTriggerRule(i, resolveLegalEffect));
  const scoreable = triggerIssues.filter((i) => i.remediation !== null && i.remediation !== undefined);
  const scoreableIssues = scoreable.length;

  const inversions = scoreable.filter((i) => i.remediation!.actionType === "REVISE_DOCUMENT").length;
  const resolveWithAhjCount = scoreable.filter((i) => i.remediation!.actionType === "RESOLVE_WITH_AHJ").length;

  return {
    scoreableIssues,
    inversions,
    jurisdictionRemediationInversionRate: scoreableIssues === 0 ? null : inversions / scoreableIssues,
    resolveWithAhjCount,
    resolveWithAhjRate: scoreableIssues === 0 ? null : resolveWithAhjCount / scoreableIssues,
  };
}

/** Micro-aggregates several JurisdictionRemediationInversionResults (e.g. one per case) by summing counts and computing rates from the sums — same convention as aggregateEvidenceCoverage above. */
export function aggregateJurisdictionRemediationInversion(
  results: JurisdictionRemediationInversionResult[]
): JurisdictionRemediationInversionResult {
  const scoreableIssues = results.reduce((sum, r) => sum + r.scoreableIssues, 0);
  const inversions = results.reduce((sum, r) => sum + r.inversions, 0);
  const resolveWithAhjCount = results.reduce((sum, r) => sum + r.resolveWithAhjCount, 0);
  return {
    scoreableIssues,
    inversions,
    jurisdictionRemediationInversionRate: scoreableIssues === 0 ? null : inversions / scoreableIssues,
    resolveWithAhjCount,
    resolveWithAhjRate: scoreableIssues === 0 ? null : resolveWithAhjCount / scoreableIssues,
  };
}

// --- Action-type consistency across repeats -----------------------------------
//
// Reuses the SAME shared `matchIssuePairs()` helper (see "Shared issue-
// matching helper" above) computeIssueLevelConsistency()/
// computeEvidenceConsistency()/computeEvidenceLabelGrounding() already rely
// on — no new matching system. For every matched issue-pair across a case's
// valid repeats, compares each side's NORMALIZED `actionType` (via
// remediationDistributionKey() — a null remediation normalizes to "NULL",
// exactly like the distribution metric above) — NEVER the free-form `action`
// prose, so wording differences alone can never count as instability.

type RemediationConsistencyIssue = DeltaIssue & { remediation?: IssueRemediation | null };

export type RemediationConsistencyInput = {
  issues: RemediationConsistencyIssue[];
};

export type RemediationActionTypeConsistencyResult = {
  /** Total matched issue-pairs across every pair of a case's valid repeats whose actionType was compared — the SAME matching concept as computeEvidenceConsistency's matchedPairs. */
  matchedPairs: number;
  /** Of matchedPairs, how many had the same normalized actionType (including "NULL" on both sides) on both sides of the pair. */
  stablePairs: number;
  /** stablePairs / matchedPairs; null when matchedPairs === 0 — nothing was matched to compare, NOT the same as perfect or zero stability. */
  stabilityRate: number | null;
};

export function computeRemediationActionTypeConsistency(
  repeats: RemediationConsistencyInput[]
): RemediationActionTypeConsistencyResult {
  if (repeats.length < 2) {
    return { matchedPairs: 0, stablePairs: 0, stabilityRate: null };
  }

  let matchedPairs = 0;
  let stablePairs = 0;

  for (let i = 0; i < repeats.length; i++) {
    for (let j = i + 1; j < repeats.length; j++) {
      const pairs = matchIssuePairs(repeats[i].issues, repeats[j].issues);
      for (const { a, b } of pairs) {
        matchedPairs++;
        if (remediationDistributionKey(a.remediation) === remediationDistributionKey(b.remediation)) {
          stablePairs++;
        }
      }
    }
  }

  if (matchedPairs === 0) {
    return { matchedPairs: 0, stablePairs: 0, stabilityRate: null };
  }

  return { matchedPairs, stablePairs, stabilityRate: stablePairs / matchedPairs };
}

// Deliberately no aggregateRemediationActionTypeConsistency() micro-aggregate
// here — the run-level number (EvalMetrics.meanRemediationActionTypeConsistency,
// see runner.ts) uses the SAME "mean of each case's own rate, excluding
// cases with nothing to compare" convention as
// meanEvidenceConsistencyScore/computeEvidenceConsistency above, which
// likewise has no micro-aggregate helper — see that section for why.
