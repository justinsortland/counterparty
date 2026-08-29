import type { PermitType, ProjectType, ReviewVerdict } from "@prisma/client";
import type { ArtifactMeta, ReviewResult } from "../ai/reviewer";
import type {
  EvidenceConsistencyResult,
  EvidenceCoverageResult,
  EvidenceRefsPerIssueStats,
  GroundingValidationFailureResult,
  IssueLevelConsistencyResult,
  MatchedIssueOverlapAggregate,
  MatchedIssueOverlapResult,
  MissingDocAggregate,
  MissingDocMetrics,
  MissingDocSetConsistencyResult,
  VerdictAccuracyResult,
  VerdictPairwiseConsistencyResult,
  VerdictSeverityAggregate,
  VerdictSeverityConsistencyResult,
} from "./metrics";

// ---------------------------------------------------------------------------
// Ground-truth label provenance
//
// PROVISIONAL_NOT_HUMAN_REVIEWED — a judgment call (verdict, or a missing-doc
//   call that depends on reading the scope of work) written by whoever
//   authored the case file. NOT a validated benchmark label. Must be reviewed
//   by a human before being treated as ground truth.
// DERIVED_FROM_PROFILE_RULES — mechanically computable from the case's own
//   artifacts + the profile's requiredDocuments list (i.e. the same
//   deterministic diff production's computeCoverage() would produce). Only
//   applies to missing-doc labels, never to verdicts, which always require
//   judgment.
// HUMAN_REVIEWED — a judgment-dependent expected label (verdict, or a
//   missing-doc call that depends on reading the scope of work) that has
//   been manually reviewed by the repo owner against the case's synthetic
//   inputs, the selected review profile, and Counterparty's documented
//   review/verdict semantics. This is the only status that means the label
//   is validated ground truth rather than a placeholder.
// ---------------------------------------------------------------------------

export type LabelStatus = "PROVISIONAL_NOT_HUMAN_REVIEWED" | "DERIVED_FROM_PROFILE_RULES" | "HUMAN_REVIEWED";

export type ExpectedMissingDoc = {
  label: string;
  labelStatus: LabelStatus;
  note?: string;
};

export type BenchmarkCase = {
  id: string;
  description: string;
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  scopeOfWork: string;
  reviewContext: string | null;
  artifacts: ArtifactMeta[];
  expected: {
    verdict: ReviewVerdict;
    verdictLabelStatus: LabelStatus;
    missingDocs: ExpectedMissingDoc[];
  };
};

export type RepeatOutcome =
  | { repeatIndex: number; validationSucceeded: true; latencyMs: number; result: ReviewResult }
  | { repeatIndex: number; validationSucceeded: false; latencyMs: number; error: string };

export type CaseResult = {
  caseId: string;
  profileId: string;
  /** REVIEW_PROFILES_VERSION (lib/ai/review-profiles.ts) at the time this case was run — see runner.ts's runCase(). */
  profileVersion: string;
  requiredDocuments: string[];
  repeats: RepeatOutcome[];
};

export type RunMetadata = {
  runId: string;
  timestamp: string;
  model: string;
  promptVersion: string;
  mock: boolean;
  gitSha: string | null;
  repeatsPerCase: number;
  caseCount: number;
};

export type CaseMetrics = {
  caseId: string;
  /** Fraction of repeats whose response survived validateAndNormalize() without throwing — see metrics.ts computeValidationSuccessRate() */
  validationSuccessRate: number;
  verdictAccuracy: VerdictAccuracyResult;
  missingDocPerRepeat: MissingDocMetrics[];
  missingDocMean: { precision: number; recall: number; f1: number };
  /**
   * Whole-output (verdict + issues + missingDocs) pairwise agreement across
   * this case's valid repeats, via computeDelta() — see evals/README.md
   * "Issue-level consistency". Renamed from `consistency`; computation is
   * UNCHANGED from before the rename. One of four distinct consistency
   * signals — see the other three fields below, none of which are sub-parts
   * of this one.
   */
  issueLevelConsistency: IssueLevelConsistencyResult;
  /**
   * Matched-issue F1/Jaccard partial-credit metrics, over the SAME repeat-pairs
   * issueLevelConsistency evaluates — see evals/README.md "Matched-issue
   * overlap metrics". Complementary to issueLevelConsistency, not a
   * replacement for it. Optional for the same backward-compatibility reason
   * as the evidence-grounding fields below; the CURRENT runner.ts always
   * sets it.
   */
  matchedIssueOverlap?: MatchedIssueOverlapResult;
  /** Verdict-ONLY pairwise agreement across this case's valid repeats — see evals/README.md. */
  verdictPairwiseConsistency: VerdictPairwiseConsistencyResult;
  /** Canonicalized missing-doc SET-ONLY pairwise agreement across this case's valid repeats — see evals/README.md. */
  missingDocSetConsistency: MissingDocSetConsistencyResult;
  /** Per-repeat (not pairwise) verdict/severity semantic self-consistency against the production mapping — see evals/README.md. */
  verdictSeverityConsistency: VerdictSeverityConsistencyResult;
  /**
   * Evidence grounding metrics (Commit 3) — see evals/README.md "Evidence
   * grounding metrics". Optional so a `CaseMetrics` object loaded from a run
   * persisted before this field existed (or any other producer that hasn't
   * been updated) type-checks and can be handled defensively by
   * lib/eval/format.ts rather than crashing. Every CaseMetrics object
   * produced by the CURRENT runner.ts always sets all four fields.
   */
  evidenceCoverage?: EvidenceCoverageResult;
  evidenceRefsPerIssue?: EvidenceRefsPerIssueStats;
  /** A NEW, independent signal alongside issueLevelConsistency above — not a replacement for it and not guaranteed to agree with it. */
  evidenceConsistency?: EvidenceConsistencyResult;
  groundingValidationFailureRate?: GroundingValidationFailureResult;
};

export type EvalMetrics = {
  /** Fraction of ALL repeats across the run whose response survived validateAndNormalize() without throwing — NOT a raw-model-output "schema validity" measure, see metrics.ts computeValidationSuccessRate() */
  overallValidationSuccessRate: number;
  overallVerdictAccuracy: VerdictAccuracyResult;
  /** Micro-aggregated (summed tp/fp/fn) across every valid repeat of every case — see metrics.ts */
  overallMissingDocMetrics: MissingDocAggregate;
  /**
   * Mean of each case's issueLevelConsistency.agreementRate (excluding cases
   * with insufficient data). Renamed from `meanConsistencyAgreementRate`;
   * computation is UNCHANGED from before the rename. null when no case had
   * >= 2 valid repeats to compare (nothing to aggregate) — see runner.ts.
   */
  meanIssueLevelConsistencyAgreementRate: number | null;
  /**
   * Run-level matched-issue F1/Jaccard — pooled directly across every case's
   * individual per-pair scores into one flat list, then averaged once (NOT
   * a mean of each case's own mean) — see evals/README.md "Matched-issue
   * overlap metrics". Optional for the same backward-compatibility reason as
   * the evidence-grounding fields below; the CURRENT runner.ts always sets it.
   */
  overallMatchedIssueOverlap?: MatchedIssueOverlapAggregate;
  /** Micro-aggregated (summed pairs/agreementPairs across all cases) verdict-only pairwise consistency — see evals/README.md. */
  overallVerdictPairwiseConsistency: VerdictPairwiseConsistencyResult;
  /** Micro-aggregated missing-doc-set pairwise consistency — see evals/README.md. */
  overallMissingDocSetConsistency: MissingDocSetConsistencyResult;
  /** Aggregated (summed) verdict/severity semantic self-consistency across every valid repeat of every case — see evals/README.md. */
  overallVerdictSeverityConsistency: VerdictSeverityAggregate;
  /**
   * Run-level evidence grounding metrics (Commit 3) — see evals/README.md
   * "Evidence grounding metrics". Optional for the same backward-compatibility
   * reason as CaseMetrics's evidence fields above; the CURRENT runner.ts
   * always sets all four fields.
   */
  overallEvidenceCoverage?: EvidenceCoverageResult;
  overallEvidenceRefsPerIssue?: EvidenceRefsPerIssueStats;
  /** Mean of each case's evidenceConsistency.meanJaccardSimilarity, excluding cases with matchedPairs === 0 — the SAME aggregation style as meanIssueLevelConsistencyAgreementRate above, for direct side-by-side comparability. null when no case had a matched issue-pair to compare. */
  meanEvidenceConsistencyScore?: number | null;
  overallGroundingValidationFailureRate?: GroundingValidationFailureResult;
  perCase: CaseMetrics[];
};

export type BenchmarkRun = {
  metadata: RunMetadata;
  cases: BenchmarkCase[];
  caseResults: CaseResult[];
  metrics: EvalMetrics;
};
