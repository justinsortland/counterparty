import type { IssueSeverity, PermitType, ProjectType, ResolutionStatus, ReviewVerdict } from "@prisma/client";
import type { ArtifactMeta, ReviewResult } from "../ai/reviewer";
import type { NormalizedApplicabilityFacts } from "../rules/select-pack";
import type {
  EvidenceConsistencyResult,
  EvidenceCoverageResult,
  EvidenceLabelGroundingAggregate,
  EvidenceLabelGroundingResult,
  EvidenceRefsPerIssueStats,
  GroundingValidationFailureResult,
  IssueLevelConsistencyResult,
  JurisdictionRemediationInversionResult,
  MatchedIssueOverlapAggregate,
  MatchedIssueOverlapResult,
  MissingDocAggregate,
  MissingDocMetrics,
  MissingDocRemediationAlignmentResult,
  MissingDocSetConsistencyResult,
  RemediationActionTypeConsistencyResult,
  RemediationActionTypeDistribution,
  RemediationCoverageResult,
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

// ---------------------------------------------------------------------------
// Evidence-grounding labels (Commit 3; evidence field split in the
// follow-up "Refine human evidence labels" commit)
//
// For a single expected issue, records which evidence IDs (EvidenceItem['id']
// — lib/ai/reviewer.ts, e.g. "scope:scopeOfWork", "doc:electrical-single-
// line-diagram", "excerpt:<artifactId>:p<pageNumber>:c<chunkIndex>" for a
// page-addressable PDF/OCR excerpt, or "excerpt:<artifactId>:c<chunkIndex>"
// — no page segment — for a non-page-addressable DOCX excerpt, see
// buildEvidenceCatalog() in lib/ai/reviewer.ts) count as required vs.
// acceptable support. Every ID form is treated as an opaque string
// throughout lib/eval (metrics.ts/runner.ts never parse or assume a `:p`
// segment), so both forms already work here unchanged. This is purely
// additive alongside the existing verdict/missing-doc expected-label
// structure above — it does not change either.
//
// Two separate reference sets, not one, because "evidence needed to
// substantiate this issue" and "evidence that is legitimate extra support but
// not strictly necessary" are different things and were previously conflated
// under a single `evidenceRefs` field:
//   - `requiredEvidenceIds` — evidence the human reviewer considers NECESSARY
//     to substantiate this expected issue. Used as recall's reference set
//     (lib/eval/metrics.ts computeEvidenceLabelScore()) — a repeat that omits
//     a required ID is penalized on recall even if it cites other,
//     legitimately-relevant-but-non-essential evidence.
//   - `acceptableEvidenceIds` — every ID that counts as valid support for
//     this issue, i.e. `requiredEvidenceIds` PLUS any additional/optional IDs
//     that would genuinely help substantiate the claim without being
//     strictly necessary. Used as precision's reference set — a repeat is
//     never penalized on precision for citing a legitimate optional ID on
//     top of the required ones.
// Invariant: `requiredEvidenceIds` must be a subset of `acceptableEvidenceIds`
// (every required ID is, by definition, also acceptable). NOT enforced at
// runtime (see the header comment above computeEvidenceLabelScore() in
// lib/eval/metrics.ts for why) — covered instead by a fixture-level
// regression test in lib/eval/__tests__/metrics.test.ts.
//
// `severity`/`category`/`description`/`codeReference` together form a
// DeltaIssue-shaped stub (lib/ai/review-delta.ts) used ONLY to locate the
// corresponding actual issue in a repeat's ReviewResult, via the EXISTING
// matchIssuePairs()/computeDelta()-based matcher already shared by
// issue-level consistency, evidence consistency, and matched-issue overlap
// (lib/eval/metrics.ts) — no new matching logic. The stub is never scored or
// persisted as ground truth on its own; only the two evidence-id fields are.
// `severity` is required only to satisfy the matcher's DeltaIssue shape — it
// is not read by the matcher (see review-delta.ts's issueHasMatchIn(), which
// only looks at category/description/codeReference) and is not itself a
// label.
//
// `labelStatus` reuses the SAME LabelStatus used for verdict/missing-doc
// labels above, rather than a separate enum: PROVISIONAL_NOT_HUMAN_REVIEWED
// and HUMAN_REVIEWED both apply directly to an evidence label the same way
// they apply to a verdict/missing-doc label (a hand-authored judgment call
// vs. one a human has reviewed and confirmed). DERIVED_FROM_PROFILE_RULES is
// not expected to ever apply here — it's specific to a missing-doc label
// that is a purely mechanical diff of requiredDocuments minus attached
// labels, a concept that doesn't have an evidence-label analog — but the
// type is shared rather than duplicating a near-identical two-value enum for
// this one field.
// ---------------------------------------------------------------------------

export type ExpectedIssueEvidenceLabel = {
  severity: IssueSeverity;
  category: string;
  description: string;
  codeReference: string | null;
  /** Evidence IDs the human reviewer considers NECESSARY to substantiate this expected issue — recall's reference set. Must be a subset of acceptableEvidenceIds. */
  requiredEvidenceIds: string[];
  /** Evidence IDs considered acceptable support for this expected issue (requiredEvidenceIds plus any legitimate optional/additional IDs) — precision's reference set. Small and human-reviewable — not an exhaustive list. */
  acceptableEvidenceIds: string[];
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
  /**
   * Trusted-resolver fields (lib/geo/) for deterministic LOCAL rule-pack
   * eligibility testing only (multi-pack composition, Commit 3) — see
   * lib/ai/reviewer.ts's ReviewInput.resolvedJurisdictionId/resolutionStatus
   * and lib/rules/select-pack.ts's selectRulePacks(). Optional; absent
   * defaults to null/"UNRESOLVED" (no LOCAL pack eligible) inside
   * runner.ts's runCase() — the same default selectRulePacks() itself
   * treats as non-eligible. Never populated from raw address/jurisdiction
   * text — same trust boundary runtime enforces. Since the real RULE_PACKS
   * registry contains zero LOCAL packs, setting these fields on a case
   * cannot itself cause a LOCAL pack to apply in a real eval run; they
   * exist so the plumbing (case -> ReviewInput -> selectRulePacks()) is
   * exercised end-to-end and remains provably inert without one.
   */
  resolvedJurisdictionId?: string | null;
  resolutionStatus?: ResolutionStatus;
  /**
   * Synthetic, normalized Submission applicability facts (Commit 2 —
   * Coastal Zone gating) for deterministic LOCAL rule-pack eligibility
   * testing only — see lib/rules/select-pack.ts's SelectRulePacksContext.
   * applicabilityFacts and lib/ai/reviewer.ts's ReviewInput.applicabilityFacts.
   * Optional; absent means every fact is effectively UNKNOWN inside
   * runner.ts's runCase() — same default selectRulePacks() itself treats as
   * unsatisfied for any pack that declares an applicabilityFacts
   * requirement. Never populated from a live GIS call or human label — pure
   * synthetic test data, exactly like resolvedJurisdictionId/
   * resolutionStatus above.
   */
  applicabilityFacts?: NormalizedApplicabilityFacts;
  expected: {
    verdict: ReviewVerdict;
    verdictLabelStatus: LabelStatus;
    missingDocs: ExpectedMissingDoc[];
    /** Optional candidate/approved evidence-grounding labels (Commit 3) — see evals/README.md "Evidence-label grounding (human-reviewed)". Absent on cases with no evidence labels (the default for most of the 12 fixtures). */
    issueEvidence?: ExpectedIssueEvidenceLabel[];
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
  /**
   * Human-reviewed evidence-label precision/recall/F1 (Commit 3) — see
   * evals/README.md "Evidence-label grounding (human-reviewed)". Distinct
   * from evidenceConsistency above (which has no external ground truth and
   * only compares repeats against each other). ONLY labels with
   * labelStatus === "HUMAN_REVIEWED" on benchCase.expected.issueEvidence
   * ever contribute — as of Commit 3 that is zero for every case, so this
   * field is always the null/"not measured" shape on every CaseMetrics this
   * commit produces. Optional for the same backward-compatibility reason as
   * the other evidence-grounding fields above.
   */
  evidenceLabelGrounding?: EvidenceLabelGroundingResult;
  /**
   * Remediation metrics (remediation calibration + eval instrumentation
   * commit) — see evals/README.md "Remediation metrics". Optional for the
   * same backward-compatibility reason as the evidence-grounding fields
   * above (a CaseMetrics loaded from a run persisted before these fields
   * existed still type-checks); the CURRENT runner.ts always sets all five.
   */
  remediationCoverage?: RemediationCoverageResult;
  remediationActionTypeDistribution?: RemediationActionTypeDistribution;
  missingDocRemediationAlignment?: MissingDocRemediationAlignmentResult;
  /** Highest-priority remediation metric — see evals/README.md. */
  jurisdictionRemediationInversion?: JurisdictionRemediationInversionResult;
  remediationActionTypeConsistency?: RemediationActionTypeConsistencyResult;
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
  /**
   * Run-level human-reviewed evidence-label precision/recall/F1 (Commit 3) —
   * see evals/README.md "Evidence-label grounding (human-reviewed)". Pools
   * every case's scored (label × matched valid repeat) instances into one
   * flat list before averaging (same pooling convention as
   * overallMatchedIssueOverlap above), rather than a mean of per-case means.
   * Optional for the same backward-compatibility reason as the other
   * evidence-grounding fields above; the CURRENT runner.ts always sets it.
   */
  overallEvidenceLabelGrounding?: EvidenceLabelGroundingAggregate;
  /**
   * Run-level remediation metrics (remediation calibration + eval
   * instrumentation commit) — see evals/README.md "Remediation metrics".
   * Optional for the same backward-compatibility reason as the other
   * optional metrics above; the CURRENT runner.ts always sets all five.
   */
  overallRemediationCoverage?: RemediationCoverageResult;
  overallRemediationActionTypeDistribution?: RemediationActionTypeDistribution;
  overallMissingDocRemediationAlignment?: MissingDocRemediationAlignmentResult;
  overallJurisdictionRemediationInversion?: JurisdictionRemediationInversionResult;
  /** Mean of each case's remediationActionTypeConsistency.stabilityRate, excluding cases with matchedPairs === 0 — same "mean of case scores, excluding nothing-to-compare cases" convention as meanEvidenceConsistencyScore above, for direct comparability. null when no case had a matched pair. */
  meanRemediationActionTypeConsistency?: number | null;
  perCase: CaseMetrics[];
};

export type BenchmarkRun = {
  metadata: RunMetadata;
  cases: BenchmarkCase[];
  caseResults: CaseResult[];
  metrics: EvalMetrics;
};
