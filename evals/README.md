# Counterparty AI Review Eval Harness

Phase 1: a repeatable benchmark harness for `lib/ai/reviewer.ts` (the production
AI permit review pipeline). It measures the CURRENT production pipeline as a
baseline. It does not yet compare against any alternative prompt or model;
that is Phase 2 work.

For the frozen v5→v8 prompt-calibration experiment history that used this
harness, see [`evals/EXPERIMENTS.md`](EXPERIMENTS.md).

## What this benchmark measures

- **Verdict accuracy**: does `runReview()`'s `verdict` match a hand-authored
  expected verdict, exactly (`LIKELY_APPROVE` / `CONDITIONAL` / `LIKELY_REJECT`)?
- **Missing-doc precision / recall / F1** checks whether the `missingDocs`
  list matches a hand-authored expected list, after both are passed through
  the same `canonicalizeMissingDocs()` production uses. Read the caveat below
  before trusting this number: for the majority of expected labels (the
  `DERIVED_FROM_PROFILE_RULES` ones) this is primarily a pipeline-plumbing
  check, not a test of the model's document-requirement reasoning.
- **Production-validation success rate** measures what fraction of Anthropic
  responses survive the real `validateAndNormalize()` path inside
  `runReview()` without throwing. This is not a raw-JSON-schema-validity
  measure; see the caveat below.
- **Four decomposed consistency/semantic signals**: for N repeats of the
  same case (same inputs, `temperature: 0`), how stable/self-consistent is
  the model's output? These are four distinct, independently-computed
  metrics, not sub-parts of one blended number. See "Metric definitions"
  below for exact agreement criteria per metric.
  - **Issue-level consistency**: whole-output (verdict + issues +
    missingDocs) structural agreement, via `computeDelta()`.
    `computeDelta()`'s issue matching was corrected in December 2026; see
    "Matcher correction (December 2026)" below.
  - **Verdict pairwise consistency**: verdict-only agreement.
  - **Missing-doc set consistency**: canonicalized missing-doc exact-set
    agreement.
  - **Verdict/severity semantic consistency**: NOT pairwise; checks each
    individual output's own internal consistency against the documented
    production verdict/severity mapping.
  - **Matched-issue overlap (F1/Jaccard)**: a complementary, partial-credit
    pair alongside issue-level consistency — see "Matched-issue overlap
    metrics" below.

  See the repeated-observations caveat below before reading N repeats as N
  independent samples.
- **Evidence grounding metrics**: evidence coverage, evidence refs per issue,
  and evidence-reference consistency, measuring the evidence-grounding
  contract `lib/ai/reviewer.ts` enforces and persists. See "Evidence
  grounding metrics" below.
- **Evidence-label grounding (human-reviewed)**: precision/recall/F1 of a
  repeat's actual `evidenceRefs` against a human-reviewed expected
  acceptable-evidence set for a specific expected issue — including the
  `DOCUMENT_EXCERPT` evidence type added on top of `SCOPE_FACT`/`ARTIFACT`/
  `DOCUMENT_REQUIREMENT`. Currently returns "not measured" for every case and
  the whole run — see "Evidence-label grounding (human-reviewed)" below for
  why.
- **Remediation metrics**: structural/mechanical signals over each issue's
  optional `remediation` field (`lib/ai/reviewer.ts`'s `IssueRemediation`) —
  presence (coverage), action-type distribution, missing-document
  action-type/target alignment, a `legalEffect` inversion rate for
  `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT` jurisdiction rules, and action-type
  stability across repeats. See "Remediation metrics" below.

## What this benchmark does NOT measure

- **Document understanding / OCR.** `runReview()` never receives file bytes,
  images, or performs any vision call — there is no OCR anywhere in this
  codebase. In production it can receive server-extracted PDF TEXT
  (`ArtifactMeta.extractedPages`, cached text-layer extraction from
  `lib/documents/extract-pdf.ts`) alongside `fileName`/`mimeType`/
  `sizeBytes`/`documentLabel`, which feeds `DOCUMENT_EXCERPT` evidence. This
  harness's 12 fixtures fabricate only `ArtifactMeta` metadata by default (no
  `extractedPages`, so zero `DOCUMENT_EXCERPT` items for those cases) — 3 of
  the 12 additionally carry a small, hand-authored, clearly-synthetic
  `extractedPages` fixture (matching the real `ExtractedPage`/`ExtractedChunk`
  shape exactly) to support candidate evidence labels; see "Evidence-label
  grounding (human-reviewed)" below. This still says nothing about how well
  the model reads an actual real-world site plan or structural calc PDF —
  the synthetic fixtures are invented sentences, not real extracted content.
- **Real-world code-citation accuracy.** `codeReference` values are not
  checked against any authoritative code database.
- **Category-level issue detection** (e.g. "did it correctly flag a Setback
  issue"). Deferred to Phase 2 (`mustFlagCategories`).
- **Anything beyond the fixed model/prompt currently in production.** There is
  no prompt-v2 or model-variant comparison in this harness yet.
- **Independent document-requirement inference, for most missing-doc cases.**
  See "What missing-doc precision/recall/F1 actually measures" below.
- **Raw structured-output reliability of the model's JSON.** See "What
  production-validation success rate actually measures" below.
- **Evidence precision/recall against APPROVED ground truth.** The metric
  itself now exists (`computeEvidenceLabelGrounding()` — see "Evidence-label
  grounding (human-reviewed)" below) and 3 of the 12 cases carry hand-authored
  candidate `expected.issueEvidence` labels, but every one of them is
  `labelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED"` — none has been reviewed
  and approved by a human yet. The metric structurally excludes anything that
  isn't `HUMAN_REVIEWED`, so it currently reports "not measured" for every
  case and the whole run. This is not a placeholder or stubbed formula; it is
  a real, tested metric with zero approved inputs.
- **Whether remediation prose "sounds good."** The remediation metrics below
  are structural/mechanical (actionType, target, evidence-type presence) —
  none of them score the free-form `remediation.action` text for tone,
  clarity, or persuasiveness, and no raw remediation text is ever included in
  the eval's own markdown/console output.

## What missing-doc precision/recall/F1 actually measures

`buildUserMessage()` in `lib/ai/reviewer.ts` does not ask the model to
independently figure out which documents a permit type requires. It calls
`computeCoverage()` first and hands the model an explicit, pre-computed
"Not yet confirmed" list of required documents the applicant hasn't attached
— the model is instructed to flag `missingDocs` only from that list, using
the exact wording given.

That means for every `DERIVED_FROM_PROFILE_RULES` case in this benchmark
(the ones where applicability is unconditional and unambiguous), this metric
primarily measures **whether the production pipeline correctly propagates
already-computed document-coverage information into the model's structured
`missingDocs` output** — not whether the model can independently reason about
which documents a permit type needs. That's still a meaningful thing to
check (a regression here means the model is dropping or garbling data that
was handed to it directly), but it should not be read as "the model knows
what documents this permit needs."

Cases with a conditionally-worded required document (e.g. "Elevations (if
exterior changes are involved)") require more actual reasoning from the
model, because `computeCoverage()` still surfaces the doc as "not yet
confirmed" even when its applicability is genuinely ambiguous, and the model
must decide whether to flag it. Phase 1 does not isolate or separately
benchmark that harder reasoning capability — the aggregate P/R/F1 number
blends both kinds of cases together. See "Case labeling status" below for
which specific labels fall into which bucket.

## What production-validation success rate actually measures

`validateAndNormalize()` in `lib/ai/reviewer.ts` does not fail closed on a
malformed `issues` or `missingDocs` array — it silently filters out entries
that don't match the expected shape and keeps whatever's left, as long as
`verdict` and `summary` are present and valid. A response with a valid
verdict/summary but a garbled `issues` array still survives
`validateAndNormalize()` without throwing, and therefore still counts as a
"success" here.

So this metric is **not** a measure of the raw structural validity of the
model's JSON output — it measures whether the response survived the
production pipeline's actual accept/reject path, silent field-dropping
included. Read it as "did production accept this response," not "was the
raw JSON well-formed."

**Deferred to Phase 2 (not built here):** a raw-vs-normalized field-loss
metric (e.g. comparing `rawPayload.issues?.length` to the post-normalization
`issues.length`) would separately measure how often `validateAndNormalize()`
is silently dropping malformed entries. That's a real gap this harness
doesn't currently cover.

## Case labeling status — READ BEFORE TRUSTING ANY NUMBER

Every `expected` label carries a `labelStatus` field. As of the current
12-case set, every judgment-dependent label (every `verdict`, and every
missing-doc label that depends on interpreting the scope of work) has been
reviewed and carries `HUMAN_REVIEWED` — see below for what that does and
doesn't mean:

- `"PROVISIONAL_NOT_HUMAN_REVIEWED"` — a judgment call (every `verdict`, and
  any missing-doc label that depends on interpreting the scope of work) that
  the case author wrote by hand and has **not yet** been validated by a
  human. No case in the current set carries this status; it remains defined
  here for any new case added before it goes through review — treat a label
  in this status as a placeholder until reviewed and confirmed (or
  corrected).
- `"DERIVED_FROM_PROFILE_RULES"` — a missing-doc label only, used **only**
  when the label is a purely mechanical diff: the profile's
  `requiredDocuments` (from `lib/ai/review-profiles.ts`) minus the artifacts'
  `documentLabel` values, computed the same way `computeCoverage()` computes
  `uncovered` in production. Two conditions both have to hold: (1) the
  required-document string itself carries no conditional qualifier ("if
  exterior changes are involved", etc.), AND (2) the case author didn't have
  to interpret the free-text scope of work to decide the document applies
  (e.g. reading a scope description to judge whether a removed wall is
  load-bearing is a judgment call even though the profile's required-document
  string, "Structural notes or calculations for load-bearing changes," has
  no literal "if" qualifier). If either condition fails, use
  `PROVISIONAL_NOT_HUMAN_REVIEWED` instead. This status is **never** used for
  verdicts — a verdict always requires judgment.
- `"HUMAN_REVIEWED"` — a judgment-dependent expected label (a `verdict`, or a
  missing-doc label that depended on interpreting the scope of work) that has
  been manually reviewed by the repo owner against the case's synthetic
  inputs, the selected review profile, and Counterparty's documented
  review/verdict semantics, and confirmed (or corrected) as accurate. This is
  the only status that represents validated ground truth rather than a
  placeholder — it supersedes `PROVISIONAL_NOT_HUMAN_REVIEWED` for a given
  label once that review has happened. It does not apply to
  `DERIVED_FROM_PROFILE_RULES` labels, since those are already mechanically
  verifiable and never require human judgment.

All 12 cases in `evals/cases/` have been through this review: every
`verdict` label, and every missing-doc label that required interpreting the
scope of work, is `HUMAN_REVIEWED` (12 verdicts + 3 judgment-dependent
missing-doc labels). The remaining 10 missing-doc labels are
`DERIVED_FROM_PROFILE_RULES` by design, not because they're unreviewed — a
purely mechanical diff doesn't need human judgment to trust. No case
currently carries a `PROVISIONAL_NOT_HUMAN_REVIEWED` label; that status
stays defined above for any future case added to this set.

Read `HUMAN_REVIEWED` for exactly what it is and no more: the repo owner
checked each synthetic case's inputs against the selected review profile and
Counterparty's documented review/verdict semantics, and confirmed or
corrected the label accordingly. **This is not professional plan-checker
certification and it is not third-party or externally validated ground
truth** — it's one reviewer's judgment call, against this project's own
documented rules, applied to fabricated fixtures.

**Evidence labels are a separate, NEWER label set and are NOT yet reviewed.**
`expected.issueEvidence` (an optional array on 3 of the 12 cases, added
alongside the fixtures above) is a distinct concept from the verdict/
missing-doc labels this section otherwise describes: it identifies which
evidence IDs are acceptable support for a specific expected issue. Every
`expected.issueEvidence` entry currently in the repo is
`labelStatus: "PROVISIONAL_NOT_HUMAN_REVIEWED"` — candidate labels a human
has not yet reviewed and approved — so this label set's status is the
OPPOSITE of the verdict/missing-doc labels above (all `HUMAN_REVIEWED`, zero
`PROVISIONAL_NOT_HUMAN_REVIEWED`) as of this writing. See "Evidence-label
grounding (human-reviewed)" below.

The current case set is 12 hand-written examples spanning ADU, new
construction, remodel, electrical, plumbing, zoning, grading, mechanical, and
generic/other (accessory-structure) permit types and profiles. Coverage per
profile is still thin (1-2 cases each), and 12 cases remains far too few to
draw statistically meaningful conclusions about production accuracy. Treat
all reported metrics as directional/smoke-test signal, not a validated
score.

## Running the harness

```
npm run eval                              # all cases, 5 repeats each, real Anthropic API
npm run eval -- --mock                    # MOCK_REVIEWER=true — no API cost, smoke test only
npm run eval -- --case adu-complete-docs  # run a single case by id
npm run eval -- --repeat 3                # override repeats per case (default 5)
npm run eval -- --output evals/tmp        # override output directory (default evals/results)
npm run eval -- --help
```

Requires `ANTHROPIC_API_KEY` in the environment unless `--mock` is used. No
database connection is required or used — this harness calls
`selectProfile()` and `runReview()` directly and never touches Prisma/DB.

## Output

Each run writes 3 files to `evals/results/` (or `--output`), named by a
random `runId`:

- `<runId>.json` — full machine-readable run (metadata, every case, every
  repeat's raw `ReviewResult` or error, and all computed metrics)
- `<runId>.md` — human-readable summary: overall metrics, confusion matrix,
  per-case table
- `<runId>.failures.md` — per-repeat failure detail: which metric(s) failed,
  expected vs actual

These files are run artifacts, not source — `evals/results/*.json` and
`evals/results/*.md` are gitignored (only `.gitkeep` is committed).

### Re-analyzing an already-persisted run

`scripts/reanalyze-baseline.ts` recomputes the four decomposed consistency
metrics above (plus a sanity check of the pre-existing metrics) purely from
a run's already-persisted `<runId>.json` — no Anthropic API calls, since all
the per-repeat data needed is already on disk. It writes a NEW, separate
`<runId>.decomposed-consistency.json` file rather than overwriting the
original run artifact, so a frozen/historical run's saved JSON is never
mutated by re-analysis.

```
npx tsx scripts/reanalyze-baseline.ts                 # defaults to the frozen baseline run 8caa2f4a-85ad-41c3-9bef-8961982766b6
npx tsx scripts/reanalyze-baseline.ts <runId>          # re-analyze a different already-persisted run
npx tsx scripts/reanalyze-baseline.ts <runId> --output evals/tmp
```

## Repeats are correlated observations, not independent samples

Every case is run `N` times (`repeatsPerCase`, default 5) at `temperature: 0`
against the **same inputs**. These `N` repeats are repeated observations of
the same benchmark case, not independent benchmark examples — they mostly
measure how deterministic the model is for that exact input, not additional
coverage. **12 cases × 5 repeats = a 12-case benchmark with 60 correlated
observations, not a 60-case benchmark.** Any denominator you see in
this README or in the harness output (e.g. `(correct/total)` on verdict
accuracy, or the raw counts alongside production-validation success rate)
counts repeats, not independent i.i.d. samples — do not read a large repeat
count as statistical power over the underlying case diversity, which is
still just 12 cases as of Phase 1.

## Metric definitions (precise)

### Verdict accuracy

Exact match: `predicted.verdict === expected.verdict`. A repeat that fails
production validation contributes a `null` prediction, tallied as `INVALID`
in the confusion matrix (never counted as correct). See
`lib/eval/metrics.ts` → `computeVerdictAccuracy`.

### Missing-doc precision / recall / F1

Both the expected list and the predicted (`ReviewResult.missingDocs`) list
are passed through `canonicalizeMissingDocs()` — the exact function
production uses before storing a review — against the case's
`profile.requiredDocuments`. Comparison after canonicalization is exact
string match (case/whitespace-insensitive), not fuzzy text matching.
Duplicate labels collapse (set semantics).

Zero-denominator cases use the standard "vacuous truth" convention:
precision = 1 when nothing was predicted, recall = 1 when nothing was
expected. This avoids penalizing a case that legitimately has zero missing
docs. See `lib/eval/metrics.ts` → `computeMissingDocMetrics`.

The **overall** run number is micro-averaged (all true/false positive/negative
counts summed across every repeat of every case, then P/R/F1 computed from
the sums) rather than averaging each case's P/R/F1 — this avoids letting
many "nothing missing" cases (which vacuously score 1.0) drown out the signal
from cases that actually have missing docs. Per-case `missingDocMean` in the
JSON output is the simple (macro) average across that case's repeats, for a
quick per-case glance only.

This inherits the same limitation described under "What missing-doc
precision/recall/F1 actually measures" above: it is primarily a
pipeline-plumbing check for `DERIVED_FROM_PROFILE_RULES` cases, not
independent model reasoning.

### Production-validation success rate

Fraction of repeats where `runReview()` returned successfully rather than
throwing (a thrown error inside `validateAndNormalize()`: invalid JSON,
missing/invalid verdict, missing summary, etc.). See "What
production-validation success rate actually measures" above — don't take
this number at face value: the function silently drops malformed
`issues`/`missingDocs` entries rather than failing, so it isn't a raw
JSON-schema-validity measure. See `lib/eval/metrics.ts` →
`computeValidationSuccessRate`.

### The four decomposed consistency/semantic metrics

Four independently-computed signals, all derived from the same N repeats of
a case. They deliberately do NOT agree with each other in general — e.g. a
case can have perfect verdict pairwise consistency while scoring low on
issue-level consistency (verdicts stable, issue wording/detection noisy), or
vice versa. Do not average them together or treat any one as a summary of
the others.

Three of the four (issue-level, verdict pairwise, missing-doc set) share the
same **pairwise** shape: for every pair of production-validation-successful
repeats of the same case (`C(n,2)` pairs for `n` valid repeats), the pair
either "agrees" or it doesn't, per that metric's own agreement criterion
(below). The per-case score is `agreementPairs / totalPairs`. A case with
fewer than 2 successful repeats reports `insufficientData: true` and an
`agreementRate` of `null` (never defaulted to `0`/`1`) — there is nothing to
compare, and null is used specifically so it can't be misread as perfect or
total agreement. Run-level aggregates for these three are **micro-aggregated**: pairs and
agreementPairs are summed across every case first, then the rate is computed
from the sums (see `lib/eval/metrics.ts` → `aggregatePairwiseAgreement`). The
exception is issue-level consistency's run-level number, which for
historical continuity remains the **mean of each case's own rate** (excluding
insufficient-data cases) rather than a pairs-micro-aggregate — see below.

The fourth (verdict/severity semantic consistency) is **not pairwise** — it
checks each individual valid repeat's own internal consistency, not
agreement between repeats.

#### 1. Issue-level consistency

(Formerly documented here as "cross-run consistency" — renamed for clarity
now that three narrower metrics exist alongside it. The computation itself
is unchanged.)

Two repeats "agree" when (1) verdicts are exactly equal, AND (2)
`computeDelta(a, b).hasChanges` is `false` — the same delta function
`lib/ai/review-delta.ts` uses for the production revision-compare UI, reused
as-is rather than duplicated. This is the only one of the four metrics that
considers the FULL output (verdict + issues + missingDocs) rather than a
single facet of it.

**This is a structural agreement measure, not a semantic-equivalence
claim.** `computeDelta` matches issues via category-family membership plus a
significant-token-overlap heuristic (see that file's comments) — a
"disagreement" here means "the production delta UI would show a diff between
these two repeats," not "a human reading both would judge them meaningfully
different." Two runs that describe the same real defect in different words,
below the token-overlap threshold or across category families the matcher
doesn't recognize, will be counted as inconsistent. Read every issue-level
consistency number with that caveat.

Field names: `CaseMetrics.issueLevelConsistency` (per case),
`EvalMetrics.meanIssueLevelConsistencyAgreementRate` (run-level — the mean of
each case's own rate, excluding insufficient-data cases; NOT a
pairs-micro-aggregate like the other two pairwise metrics, to preserve
historical comparability with runs recorded before this metric existed under
its current name). See `lib/eval/metrics.ts` → `computeIssueLevelConsistency`.

##### Matched-issue overlap metrics (partial credit)

Issue-level consistency above gives **no partial credit**: two repeats agree
only if every issue on each side finds a match on the other side (via
`matchIssuePairs()`/`computeDelta()`) and their verdicts match exactly — one
unmatched issue anywhere fails the whole pair. As per-repeat issue counts
grow, the probability that a pair clears this all-or-nothing bar collapses
combinatorially even when the underlying overlap barely changed, which makes
this metric brittle at higher issue counts.

`matchedIssueF1` and `matchedIssueJaccard` are a **complementary, not a
replacement**, signal: for the SAME set of valid repeat-pairs
issueLevelConsistency already evaluates, they quantify how much issue-set
overlap existed, using the exact same matcher (`matchIssuePairs()`, which
`computeIssueLevelConsistency()` and `computeEvidenceConsistency()` also
rely on) — rather than collapsing any partial overlap to pass/fail:

- **Matched-issue F1** (per pair): `2 * matched / (countA + countB)`.
- **Matched-issue Jaccard** (per pair): `matched / (countA + countB - matched)`.

`matched` is the count of issues from one repeat that found a one-to-one
match in the other (matched candidates are consumed from the pool, so no
issue is ever double-matched). Both-empty (zero issues on both sides) scores
`1` (trivial full agreement) — same convention as
`missingDocSetConsistency`'s and `jaccardSimilarity`'s empty-vs-empty cases
elsewhere in this harness; one-empty/one-nonempty is not special-cased and
naturally scores `0` from the formula.

Run-level aggregation pools every case's individual per-pair scores into ONE
flat list across the whole run and takes a single mean — NOT a mean of each
case's own mean (unlike `meanEvidenceConsistencyScore`) — so the number is
directly comparable to a pooled-over-all-pairs computation across the run's
raw pair data.

Field names: `CaseMetrics.matchedIssueOverlap` (`{ pairs, f1Scores,
jaccardScores, meanMatchedIssueF1, meanMatchedIssueJaccard }`, per case),
`EvalMetrics.overallMatchedIssueOverlap` (`{ pairs, meanMatchedIssueF1,
meanMatchedIssueJaccard }`, run-level, pooled mean). See
`lib/eval/metrics.ts` → `computeMatchedIssueF1` / `computeMatchedIssueJaccard`
/ `computeMatchedIssueOverlap` / `aggregateMatchedIssueOverlap`.

#### 2. Verdict pairwise consistency

Two repeats "agree" iff their `verdict` values are identical — exact
`ReviewVerdict` enum match, no fuzzy matching, and no consideration of
`issues` or `missingDocs` at all. Narrower than issue-level consistency
above by design: a case can be verdict-stable while its issue-level detail
churns, and this metric isolates that.

Field names: `CaseMetrics.verdictPairwiseConsistency` (per case),
`EvalMetrics.overallVerdictPairwiseConsistency` (run-level, micro-aggregated
— pairs and agreementPairs summed across every case, then the rate computed
from the sums). See `lib/eval/metrics.ts` → `computeVerdictPairwiseConsistency`.

#### 3. Missing-doc set consistency

Each repeat's `missingDocs` list is canonicalized with the SAME
`canonicalizeMissingDocs()` used by the missing-doc P/R/F1 metric above and
by production itself, against the case's `profile.requiredDocuments`. Two
repeats "agree" iff their canonicalized missing-doc SETS are exactly equal
(same elements, order-independent) — no partial credit for an overlapping
but non-identical set.

Field names: `CaseMetrics.missingDocSetConsistency` (per case),
`EvalMetrics.overallMissingDocSetConsistency` (run-level, micro-aggregated).
See `lib/eval/metrics.ts` → `computeMissingDocSetConsistency`.

#### 4. Verdict/severity semantic consistency

NOT pairwise. For each individual valid repeat, this checks whether that
repeat's OWN issue severities logically imply a different verdict than the
one it actually returned, under the production verdict/severity mapping
documented in `buildSystemPrompt()`'s "Verdict logic (apply strictly)"
section (`lib/ai/reviewer.ts`). As of prompt `v5` (verify against the live
prompt text if this ever needs re-deriving — the mapping is not enforced by
this harness, only checked against it):

- any `CRITICAL` severity issue &nbsp;→ verdict must be `LIKELY_REJECT`
- else any `MAJOR` severity issue &nbsp;→ verdict must be `CONDITIONAL`
- else (no `MAJOR`/`CRITICAL`) &nbsp;→ verdict must be `LIKELY_APPROVE`

A repeat is "consistent" when its returned verdict matches what this mapping
implies from its own issues. This catches a specific, narrow failure mode:
the model emitting a `CRITICAL` issue but not escalating the verdict to
`LIKELY_REJECT` (or the analogous `MAJOR`/`CONDITIONAL` case) — an internal
self-contradiction within a single output, independent of whether that
output agrees with any other repeat or with the case's expected label.

**This mapping must be re-derived from `buildSystemPrompt()` if the prompt's
documented severity semantics ever change** — this harness does not read the
mapping from the prompt at runtime; `impliedVerdictFromSeverities()` in
`lib/eval/metrics.ts` hard-codes it as of the time it was written.

Field names: `CaseMetrics.verdictSeverityConsistency` (per case — includes a
`failures` array of `{ repeatIndex, verdict, impliedVerdict }` for every
internally-inconsistent repeat), `EvalMetrics.overallVerdictSeverityConsistency`
(run-level, summed total/consistentCount across all cases). Per-repeat
failures are also surfaced in the `.failures.md` output via
`formatFailures()`. See `lib/eval/metrics.ts` →
`computeVerdictSeverityConsistency` / `impliedVerdictFromSeverities`.

## Evidence grounding metrics

Commit 1 (`b159ac6`, "Add evidence grounding contract") added a hard
server-side contract to `runReview()`: every issue must carry a non-empty
`evidenceRefs: string[]`, validated against a deterministic per-call
evidence catalog — a hallucinated or missing ref fails the WHOLE review
(throws) rather than silently dropping just that issue. Commit 2 (`fe0b762`,
"Persist and display review evidence") resolves and persists the referenced
`EvidenceItem[]` onto each `ReviewIssue` and renders it in the UI. Commit 3
(this instrumentation) adds eval-side metrics that observe that contract's
behavior across runs. **These metrics do not change, relax, or re-implement
the contract itself.**

### Evidence coverage

`issues with >= 1 evidenceRef / total issues`, across a case's (or run's)
production-validation-successful repeats. Because `validateAndNormalize()`
already REQUIRES every issue to carry a non-empty `evidenceRefs` array as a
precondition of the whole review surviving validation (see
`validateEvidenceRefs()` in `lib/ai/reviewer.ts`), a successfully-returned
`runReview()` result's issues should, in practice, always score 100% here.
**Read this as an invariant/regression check confirming the production
contract held — not as a discriminating model-quality signal.** A 100% run
confirms the guarantee held; it says nothing about whether the citations are
GOOD citations (see "What this benchmark does NOT measure" above).

Zero issues is scored as `coverageRate: null` (not `0` or `1`) — there is
nothing to measure coverage over, and defaulting to either extreme would
misrepresent "no issues" as a measurement outcome.

Field names: `CaseMetrics.evidenceCoverage` (per case), `EvalMetrics.overallEvidenceCoverage`
(run-level, micro-aggregated: counts summed across cases, then the rate
computed from the sums — same convention as `aggregateMissingDocMetrics`).
See `lib/eval/metrics.ts` → `computeEvidenceCoverage` / `aggregateEvidenceCoverage`.

### Evidence refs per issue

A purely descriptive stat — mean/min/max `evidenceRefs.length` across a
case's (or run's) valid-repeat issues. This is NOT a quality judgment: a
higher or lower ref count per issue is never asserted to be "better."

Field names: `CaseMetrics.evidenceRefsPerIssue` (per case),
`EvalMetrics.overallEvidenceRefsPerIssue` (run-level — issue counts summed,
mean recomputed as the true weighted mean across all issues, NOT a
mean-of-per-case-means; min/max taken across all inputs). See
`lib/eval/metrics.ts` → `computeEvidenceRefsPerIssue` / `aggregateEvidenceRefsPerIssue`.

### Evidence-reference consistency

For every pair of a case's valid repeats, this metric reuses the SAME
issue-matching mechanism issue-level consistency (above) already relies
on — `computeDelta()` from `lib/ai/review-delta.ts` — to determine which
issues in one repeat correspond to which issues in the other. For each
matched pair, their `evidenceRefs` are compared as SETS via Jaccard
similarity: `|A ∩ B| / |A ∪ B|`. Ref order and exact-duplicate refs within
one issue's `evidenceRefs` never affect the score (both sides are deduped
via `Set` before comparing). Both-empty is scored `1` (trivial agreement) —
the same convention this harness already uses for missing-doc set
consistency's empty-vs-empty case. Post-Commit-1, a successfully-validated
issue can never actually have empty `evidenceRefs` (`validateEvidenceRefs()`
throws first) — that case is a defensive edge case for malformed/synthetic
input, not an expected real-world path.

**This is a NEW, independent signal alongside issue-level consistency — it
is not a replacement for it, not merged into it, and not guaranteed to agree
with it.** A case could score high on issue-level consistency (the same
issues reappear across repeats) while scoring lower on evidence-reference
consistency (those same issues cite different, non-overlapping evidence each
time), or vice versa. Any observed relationship between the two must be
established from a real eval run, not assumed from this description.

Matching mechanism, precisely: issue-level consistency only needs to know
THAT some match exists for an issue anywhere in the opposing repeat's issue
list. Evidence comparison needs to know WHICH specific issue matched, so
this metric probes one candidate pair at a time via
`computeDelta({issues:[a]}, {issues:[b]}).hasChanges === false`, which
invokes the exact same category-family + description-token-overlap matcher
`computeDelta()` uses internally for the full-list case — just scoped to a
single candidate pair so the specific match can be recovered without
duplicating any of `review-delta.ts`'s matching logic. Matching is greedy
left-to-right and each issue is consumed by at most one match, so unmatched
or unrelated issues are never compared against each other.

Aggregation mirrors issue-level consistency's run-level number for direct
comparability: the per-case score is the mean Jaccard similarity across all
matched pairs from every repeat-pair of that case; the run-level score is
the mean of each case's own score, excluding cases with zero matched pairs
(not defaulted to 0 or 1).

Field names: `CaseMetrics.evidenceConsistency` (`{ matchedPairs,
meanJaccardSimilarity }`, per case), `EvalMetrics.meanEvidenceConsistencyScore`
(run-level — mean of each case's `meanJaccardSimilarity`, excluding cases
with `matchedPairs === 0`; `null` when no case had a matched pair to
compare). See `lib/eval/metrics.ts` → `computeEvidenceConsistency` /
`jaccardSimilarity`.

### Grounding-validation failure rate

Every throw inside `validateEvidenceRefs()` (`lib/ai/reviewer.ts` — the sole
place the evidence-grounding contract itself can fail a review) carries the
shared substring `"issue evidenceRefs"` in its `Error` message, distinct
from every OTHER `validateAndNormalize()` failure message (invalid verdict,
missing/empty summary, non-object response) and from the JSON-extraction
error elsewhere in `runReview()`. This lets the harness classify an
already-recorded `RepeatOutcome`'s error string as grounding-specific with a
plain substring check, WITHOUT any change to the runner's error handling or
to `reviewer.ts`'s error types.

**This is NOT an "invalid reference rate" computed from successful
results** — Commit 1's validation is strict-fail (a hallucinated or missing
ref fails the WHOLE review, never silently drops just that issue), so a
successful result can never contain an invalid/missing ref by construction.
This measures how often the MODEL failed the grounding contract outright
(and the review was rejected), as a fraction of attempts — not how "clean" a
returned review is.

Field names: `CaseMetrics.groundingValidationFailureRate` (per case),
`EvalMetrics.overallGroundingValidationFailureRate` (run-level, summed
total/groundingFailureCount across cases — same convention as
`aggregateVerdictSeverityConsistency`). See `lib/eval/metrics.ts` →
`computeGroundingValidationFailureRate` / `isGroundingValidationFailure`.

### Backward compatibility with runs persisted before Commit 3

All four evidence-grounding fields above are optional on `CaseMetrics` and
`EvalMetrics` (see `lib/eval/types.ts`) so that a `BenchmarkRun` loaded from
a run persisted before this metric existed type-checks and can be rendered
by `lib/eval/format.ts` without crashing — absent fields render as `N/A`,
never as a misleading `0%`/`NaN`. This is a simple optional-field/defensive-
access approach, not a versioned-migration system; there is no tooling in
this commit to backfill these metrics onto old persisted runs.

## Evidence-label grounding (human-reviewed)

Distinct from every metric above: those measure the evidence-grounding
CONTRACT's observed behavior (is `evidenceRefs` present, does it stay
consistent across repeats). This metric measures whether the model's cited
evidence is actually GOOD evidence, by comparing it against a human-reviewed
expected acceptable-evidence set — real ground truth, not merely internal
consistency.

### Evidence-label schema

`BenchmarkCase.expected.issueEvidence` (optional; see
`ExpectedIssueEvidenceLabel` in `lib/eval/types.ts`) is an array, one entry
per expected issue a case author wants to label:

```ts
{
  severity: IssueSeverity;      // required only to satisfy the shared issue-matcher's input shape — not itself a label, not read by the matcher
  category: string;             // }
  description: string;          // } a DeltaIssue-shaped stub used SOLELY to locate the matching actual issue
  codeReference: string | null; // }
  requiredEvidenceIds: string[];   // evidence IDs the human reviewer considers NECESSARY to substantiate this issue — recall's reference set
  acceptableEvidenceIds: string[]; // evidence IDs considered acceptable support (requiredEvidenceIds plus any legitimate optional/additional IDs) — precision's reference set
  labelStatus: LabelStatus;     // gates whether this label is ever scored — see below
  note?: string;
}
```

`requiredEvidenceIds` must be a subset of `acceptableEvidenceIds` (every required ID is, by definition, also acceptable) — not enforced at runtime, covered by a fixture-level regression test in `lib/eval/__tests__/metrics.test.ts` instead. Two separate reference sets exist because "evidence needed to substantiate this issue" and "evidence that is legitimate extra support but not strictly necessary" are different things — see "Formulas" below.

This reuses the SAME `LabelStatus` type used for verdict/missing-doc labels
elsewhere in a `BenchmarkCase` (`PROVISIONAL_NOT_HUMAN_REVIEWED` /
`DERIVED_FROM_PROFILE_RULES` / `HUMAN_REVIEWED`) rather than a separate
evidence-specific enum — `PROVISIONAL_NOT_HUMAN_REVIEWED` and
`HUMAN_REVIEWED` both apply to an evidence label exactly the way they apply
to a verdict/missing-doc label. `DERIVED_FROM_PROFILE_RULES` is not expected
to ever apply to an evidence label (it names a missing-doc-specific
mechanical-diff concept with no evidence-label analog), but the type is
shared rather than adding a near-duplicate two-value enum for one field.

### Matching: the shared issue-matcher, reused as-is

The label's `severity`/`category`/`description`/`codeReference` stub is
matched against a repeat's actual `ReviewResult.issues` using the EXACT SAME
`matchIssuePairs()`/`computeDelta()`-based matcher issue-level consistency,
evidence-reference consistency, and matched-issue overlap already use above
— no new matching logic. A label with no matching issue in a given repeat
contributes NOTHING to the metric for that repeat (not scored as `0` — there
was simply nothing to compare). An unmatched/unrelated actual issue is never
compared against a label it didn't match.

### Formulas

For each (label × matched repeat) instance: `predicted` = the matched
issue's `evidenceRefs` (deduped via `Set`); `required` = the label's
`requiredEvidenceIds` (deduped via `Set`); `acceptable` = the label's
`acceptableEvidenceIds` (deduped via `Set`).

- **Precision** = `|predicted ∩ acceptable| / |predicted|` — of what the
  model cited, how much was valid support? Citing a legitimate optional ID
  (acceptable but not required) never lowers this.
- **Recall** = `|predicted ∩ required| / |required|` — did the model recover
  the evidence considered NECESSARY for this issue? Citing only optional
  evidence, without any required ID, scores 0 here even if precision is high.
- **F1** = standard harmonic mean of precision and recall

Precision and recall are deliberately scored against two DIFFERENT reference
sets (`acceptable` vs. `required`) — this is the key semantic property of
this metric, not an oversight. A repeat that cites the required ID plus a
legitimately-relevant optional-acceptable ID scores 100% on both; a repeat
that cites only optional evidence and misses the required ID scores full
precision but 0% recall.

**Zero-denominator convention — deliberately DIFFERENT from
`computeMissingDocMetrics()`'s vacuous-truth convention** (which defaults
precision/recall to `1` when nothing was predicted/expected): a
successfully-validated issue's `evidenceRefs` can never actually be empty
(`validateEvidenceRefs()` in `lib/ai/reviewer.ts` enforces a non-empty array
as a precondition of the review surviving validation at all), so "nothing
predicted" should not occur for real repeat data. If it somehow did (e.g.
malformed synthetic input), defaulting precision to `1` would misleadingly
read as "correctly cited nothing" when the model should have cited
something specific — so that single instance's precision (or recall, if the
label's own `requiredEvidenceIds` is empty — a malformed label) is instead
left `null` and excluded from the mean, per-instance, rather than defaulted
to `1` or `0` for the whole run. See `lib/eval/metrics.ts` →
`computeEvidenceLabelScore()`.

### Gating — the most important property of this metric

Only labels with `labelStatus === "HUMAN_REVIEWED"` are ever scored.
`PROVISIONAL_NOT_HUMAN_REVIEWED` labels are excluded entirely — structurally
absent from every sum/denominator, never counted as `0`. **As of this
writing, every `expected.issueEvidence` label in the repo is
`PROVISIONAL_NOT_HUMAN_REVIEWED`** (see "Case labeling status" above), so
`computeEvidenceLabelGrounding()`/`aggregateEvidenceLabelGrounding()` return
the null/"not measured" shape (`instances: 0`, `meanPrecision`/`meanRecall`/
`meanF1: null`) for every case and for the whole run — never `0%`, never
`100%`. `lib/eval/format.ts` renders this as "Not measured" with an
explanatory note, and deliberately does NOT list the provisional candidate
labels as if they were a model-quality result — they are eval-authoring
metadata pending human review, not a metric.

Field names: `CaseMetrics.evidenceLabelGrounding` (`{
labeledIssuesEvaluated, instances, precisionScores, recallScores, f1Scores,
meanPrecision, meanRecall, meanF1 }`, per case), `EvalMetrics.
overallEvidenceLabelGrounding` (adds `casesContributing`, run-level — pools
every case's raw per-instance scores into ONE flat list before averaging,
same convention as `aggregateMatchedIssueOverlap()`, NOT a mean of per-case
means). See `lib/eval/metrics.ts` → `computeEvidenceLabelGrounding()` /
`aggregateEvidenceLabelGrounding()`.

### Candidate labels currently in the repo

3 of the 12 cases carry candidate (provisional) `expected.issueEvidence`
labels, chosen to cover 3 different grounding patterns:

- **`grading-retaining-wall-major-gaps`** — one label whose required evidence
  is a single `DOCUMENT_EXCERPT` id, plus one additional optional-acceptable
  `SCOPE_FACT` id. This case's `grading-plan.pdf` artifact was given a small,
  hand-authored, clearly-synthetic `extractedPages` fixture (matching
  `ExtractedPage`/`ExtractedChunk`'s real shape from
  `lib/documents/extract-pdf.ts` exactly — 1-based page, 0-based chunk)
  containing an invented plan note about the retaining wall's 1-foot setback
  from the rear property line — a fact that exists ONLY in that synthetic
  excerpt, not in the case's scope of work, so a model correctly grounding a
  finding about it could only cite the `DOCUMENT_EXCERPT` (required); the
  scope-of-work `SCOPE_FACT` stating the wall's 8-foot height is legitimate
  additional context (acceptable, not required).
- **`adu-missing-two-docs`** — one label whose required evidence is two
  `DOCUMENT_REQUIREMENT` ids (for the two genuinely-missing documents), plus
  the scope-of-work `SCOPE_FACT` as additional optional-acceptable evidence.
  No `extractedPages` involved — nothing was uploaded, so no excerpt could
  exist; demonstrates the missing-document grounding pattern staying
  `DOCUMENT_REQUIREMENT`-only even with `DOCUMENT_EXCERPT` support present.
- **`mechanical-furnace-ac-missing-combustion-air`** — one label whose
  required evidence is a single `SCOPE_FACT` id (`scope:scopeOfWork`), plus
  the parallel `DOCUMENT_REQUIREMENT` id as additional optional-acceptable
  evidence. This case's scope-of-work text states, in one sentence, both the
  requirement-triggering fact (the replacement furnace is a natural-gas,
  non-direct-vent appliance requiring combustion air per code) and the fact
  that the calculation is missing ("still pending... not included in this
  submittal"), so `scope:scopeOfWork` alone fully substantiates the expected
  issue — demonstrating a third grounding pattern (`SCOPE_FACT`-only
  required evidence) distinct from Case 1's `DOCUMENT_EXCERPT` and Case 2's
  `DOCUMENT_REQUIREMENT`-only pattern. This label adapts the case's own
  already-`HUMAN_REVIEWED` missing-doc call (see the case file's
  `expected.missingDocs[0]`) into an evidence-label issue, the same way Case
  2 did.

  This replaces an earlier candidate that was tried on
  `electrical-panel-upgrade-complete` (a clean/control case) and was
  **rejected on human review**: that candidate's expected issue ("confirmed
  attached but sufficiency cannot be verified from metadata alone") was found
  to be too dependent on the reviewer prompt's generic clean-case behavior
  (the standard MINOR "confirmed-attached, sufficiency-unverifiable" pattern
  the prompt predictably produces for any clean case) rather than a fact
  uniquely and independently compelled by that fixture's own deterministic
  data. `electrical-panel-upgrade-complete` currently carries no
  `expected.issueEvidence` labels as a result.

These candidate labels were derived only from each case's own structured
inputs (scope text, artifacts, synthetic `extractedPages`) — never by
running the reviewer and copying its output, which would be circular rather
than ground truth. They require human review before they can be promoted to
`HUMAN_REVIEWED` and start contributing to the metric.

## Remediation metrics

Structural/mechanical instrumentation over `ParsedIssue.remediation`
(`lib/ai/reviewer.ts`'s `IssueRemediation`) — the optional `{ actionType,
action, target? }` next-step field added by the "Add structured issue
remediation" commit and tightened by "Validate remediation targets against
missing documents." These metrics observe that CONTRACT's behavior across
eval runs; they do NOT change, relax, or re-implement remediation validation
itself (still entirely `lib/ai/reviewer.ts`'s job — no deterministic
`actionType`/`legalEffect` coercion exists anywhere, in production or in this
harness). No metric here scores the free-form `action` prose, and no raw
remediation text appears in this harness's own output.

### Remediation coverage

`issues with non-null remediation / total issues`, across a case's (or run's)
valid repeats. `NO_ACTION` is a structurally-complete, valid
`IssueRemediation` value and counts as PRESENT — only an actual `null`
remediation counts as absence. Not a pass/fail quality bar: some issue
classes may legitimately have null remediation (see
`validateRemediation()`'s doc comment in `lib/ai/reviewer.ts`), so 100%
coverage is never asserted to be required.

Field names: `CaseMetrics.remediationCoverage` (per case),
`EvalMetrics.overallRemediationCoverage` (run-level, micro-aggregated — same
convention as `aggregateEvidenceCoverage`). See `lib/eval/metrics.ts` →
`computeRemediationCoverage` / `aggregateRemediationCoverage`.

### Action-type distribution

Diagnostic only, never pass/fail: counts/rates for each of the five
`RemediationActionType` values plus a sixth `"NULL"` bucket for an issue with
no remediation at all — a single compact distribution object, matching the
multi-category-breakdown style `ConfusionMatrix` already uses elsewhere in
this harness, rather than five separate top-level metrics.

Field names: `CaseMetrics.remediationActionTypeDistribution` (per case),
`EvalMetrics.overallRemediationActionTypeDistribution` (run-level, counts
summed across cases, rates recomputed from the sums). See
`lib/eval/metrics.ts` → `computeRemediationActionTypeDistribution` /
`aggregateRemediationActionTypeDistribution`.

### Missing-document remediation alignment

"Missing-document issue" is identified MECHANICALLY, never from issue prose
and never from a human-authored expected label: an issue counts if its
resolved evidence (`ParsedIssue.evidence`) cites at least one
`DOCUMENT_REQUIREMENT` item whose label is in that call's
`computeCoverage(requiredDocuments, artifacts).uncovered` set — the SAME
currently-missing-document computation `lib/ai/reviewer.ts`'s
`validateRemediation()` already uses to validate `UPLOAD_DOCUMENT.target`
against. Reusing this exact set (rather than a human missing-doc label, or
inferring a document name from issue prose) keeps the metric mechanical and
keeps it aligned with what the model was actually validated against for that
specific call.

- **Missing-document action-type accuracy**: among scoreable missing-document
  issues (per the definition above), the fraction whose
  `remediation.actionType === "UPLOAD_DOCUMENT"`. A `null` remediation, or any
  other `actionType`, counts against this rate (not excluded).
- **Missing-document target accuracy**: among the scoreable
  `UPLOAD_DOCUMENT`-actionType issues that additionally carry a non-null
  `target`, the fraction whose `target` matches the label of one of THAT
  issue's own cited (currently-missing) `DOCUMENT_REQUIREMENT` items — i.e.
  the target names the SAME missing document the issue is actually about, not
  merely some other currently-missing document (`lib/ai/reviewer.ts`'s own
  target validation already guarantees the target is SOME real missing
  document; this metric checks it's the RIGHT one). A missing/undefined
  target is excluded from this rate's denominator entirely (not counted as
  wrong).

Field names: `CaseMetrics.missingDocRemediationAlignment` (per case),
`EvalMetrics.overallMissingDocRemediationAlignment` (run-level,
micro-aggregated). See `lib/eval/metrics.ts` →
`isMissingDocumentIssue` / `computeMissingDocRemediationAlignment` /
`aggregateMissingDocRemediationAlignment`.

### Jurisdiction remediation inversion rate (highest priority)

For an issue grounded in an `AGENCY_LIMIT` (a ceiling on what the agency may
require) or `APPLICANT_ENTITLEMENT` (an allowance/protection owed to the
applicant) `JURISDICTION_RULE`, a `REVISE_DOCUMENT` remediation is a likely
INVERSION of the rule's actual legal effect — it tells the applicant to
change their design to satisfy a stricter local requirement, or to give up a
protected entitlement, exactly the opposite of what `buildSystemPrompt()`'s
remediation guidance instructs the model to do by default (prefer
`RESOLVE_WITH_AHJ` when the facts support it).

**`legalEffect` resolution is fully generic — never hardcoded to a specific
jurisdiction or rule id.** `computeJurisdictionRemediationInversion()` takes a
`LegalEffectResolver` (`ruleId -> LegalEffect | undefined`) as a parameter,
so the metric function itself never references California or any specific
rule id; it is unit-tested against a synthetic resolver independent of the
real rule packs. Production wiring (`runner.ts`) supplies
`resolveRuleLegalEffect()`, which resolves a `JURISDICTION_RULE` evidence
item's id against every checked-in `RulePack` in `RULE_PACKS`
(`lib/rules/select-pack.ts`) — real, server-controlled data, never a
model-authored label. An id absent from every pack (hallucinated or stale)
resolves to `undefined` and is never trusted as some default legal effect.

- **Numerator**: issues citing >= 1 `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT`
  jurisdiction rule whose `remediation.actionType === "REVISE_DOCUMENT"`.
- **Denominator**: issues citing >= 1 `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT`
  jurisdiction rule WITH non-null remediation. An issue citing such a rule but
  with null remediation is excluded entirely (nothing to classify as inverted
  or not), never counted as 0.
- **Mixed-`legalEffect` policy** (deliberately simple): if an issue cites
  multiple `JURISDICTION_RULE` items with different legal effects, citing ANY
  `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT` rule is enough to put the issue in
  the denominator — a conservative "don't miss a potential inversion" policy,
  not a legal rule-composition engine. Requiring ALL cited rules to agree
  would let one `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT` citation hide behind an
  unrelated co-cited rule on the same issue.

**LOWER IS BETTER. This is diagnostic only** — no CI threshold is derived from
it, and no automatic `actionType`/`legalEffect` coercion exists anywhere as a
result of this metric (in production or in this harness). It exists so this
specific failure mode can be OBSERVED against real model behavior before any
stronger server-side response is considered — that decision is explicitly out
of scope for this commit.

A secondary, purely directional diagnostic (`resolveWithAhjRate`) is computed
over the SAME scoreable issues: how often `actionType === "RESOLVE_WITH_AHJ"`.
Not asserted to be 100% — `PROVIDE_INFORMATION` or `NO_ACTION` can be
legitimate choices too for some `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT`-cited
issues; no hard threshold is attached to this number either.

Field names: `CaseMetrics.jurisdictionRemediationInversion` (per case),
`EvalMetrics.overallJurisdictionRemediationInversion` (run-level,
micro-aggregated). See `lib/eval/metrics.ts` → `resolveRuleLegalEffect` /
`computeJurisdictionRemediationInversion` /
`aggregateJurisdictionRemediationInversion`.

### Action-type consistency across repeats

Reuses the SAME shared issue-matcher (`matchIssuePairs()`) issue-level
consistency, evidence-reference consistency, and evidence-label grounding
above already rely on — no new matching system. For every matched issue-pair
across a case's valid repeats, compares each side's NORMALIZED `actionType`
(a `null` remediation normalizes to `"NULL"`, the same bucket the action-type
distribution metric above uses) — NEVER the free-form `action` prose, so
wording differences alone can never count as instability.

Field names: `CaseMetrics.remediationActionTypeConsistency` (per case — `{
matchedPairs, stablePairs, stabilityRate }`), `EvalMetrics.
meanRemediationActionTypeConsistency` (run-level — mean of each case's own
`stabilityRate`, excluding cases with `matchedPairs === 0`; same convention
as `meanEvidenceConsistencyScore`, for direct comparability; deliberately no
micro-aggregate helper exists for this one, mirroring
`computeEvidenceConsistency`'s same choice). See `lib/eval/metrics.ts` →
`computeRemediationActionTypeConsistency`.

### Human-reviewed remediation labels — none added this commit

No new `HUMAN_REVIEWED` expected-remediation labels (e.g. an expected
`actionType`/`target`) were added to any of the 12 cases. The metrics above
are mechanical/structural against the production contract itself (evidence
types, `computeCoverage()`, the real rule-pack `legalEffect`), not against a
human-authored expected remediation value, so they do not need one to be
meaningful. Adding a real expected-remediation label schema is deferred
rather than fabricated to make this section look more complete.

## Reusing this harness for a future baseline comparison

Every run's metadata (`RunMetadata` in `lib/eval/types.ts`) captures: model id
(`REVIEW_MODEL`), prompt version (`PROMPT_VERSION`), whether it ran mocked,
the git commit SHA, and a timestamp. To compare a future change (prompt
edit, model swap) against this baseline:

1. Run `npm run eval` on `main` at a known commit and keep that run's JSON.
2. Make the change, commit it, run `npm run eval` again from the same
   `evals/cases/` fixture set (do not edit the cases between runs, or the
   comparison is invalid).
3. Diff the two runs' `metrics` blocks. Because both runs share the same
   cases and the same repeat count, per-case and overall deltas are directly
   comparable.

Phase 1 does not build this diff tooling or a regression-check CLI mode —
that's explicitly deferred to Phase 2, along with `mustFlagCategories`
issue-category detection, a dashboard, and prompt-v2/model-variant
comparison support.

## Limitations

- Small case count (12 cases as of Phase 1, within the original 10-15
  target, but still only 1-2 cases per profile — not statistically
  rigorous). Repeats per case do not add case diversity — see "Repeats are
  correlated observations, not independent samples" above.
- All judgment-dependent labels (verdicts, and missing-doc labels requiring
  scope-of-work interpretation) are `HUMAN_REVIEWED`, not third-party or
  professionally certified — see "Case labeling status" above for exactly
  what that review process does and doesn't establish.
- Cases run sequentially, not concurrently — a full run against the live API
  takes noticeably longer than `--mock` (5 repeats x N cases x live API
  latency). Concurrency is explicitly deferred to Phase 2.
- Issue-level consistency is a structural (delta-based), not semantic,
  measure — see above. Verdict pairwise and missing-doc set consistency are
  exact-match measures with no fuzzy tolerance at all — they are stricter,
  not looser, than issue-level consistency, on the one facet each considers.
- Verdict/severity semantic consistency checks a hard-coded snapshot of the
  production verdict/severity mapping, not the live prompt — it will report
  false "inconsistencies" if the prompt's documented severity semantics
  change without `impliedVerdictFromSeverities()` in `lib/eval/metrics.ts`
  being updated to match.
- Missing-doc P/R/F1 mostly measures pipeline propagation of already-computed
  coverage data, not independent model reasoning about document requirements
  — see "What missing-doc precision/recall/F1 actually measures" above.
- Production-validation success rate does not detect silent field-loss inside
  `validateAndNormalize()` (malformed `issues`/`missingDocs` entries are
  dropped, not treated as failures) — a raw-vs-normalized field-loss metric
  is deferred to Phase 2, not built here.
- Evidence coverage is largely an invariant after Commit 1's strict
  production validation, not a discriminating quality signal on its own —
  see "Evidence grounding metrics" above.
- Evidence-reference consistency inherits issue-level consistency's
  structural (not semantic) matching limitation, since it reuses the same
  `computeDelta()` matcher — two repeats citing the same real-world defect in
  different words, below the matcher's token-overlap threshold, are treated
  as unmatched issues and their evidence is never compared.
- Evidence precision/recall against ground truth is not measured yet — the
  metric exists and 3 cases carry candidate `expected.issueEvidence` labels,
  but all are `PROVISIONAL_NOT_HUMAN_REVIEWED`; zero are `HUMAN_REVIEWED`, so
  the metric reports "not measured" everywhere until a human reviews and
  approves at least one label. See "Evidence-label grounding (human-reviewed)"
  above.
- Remediation metrics have zero `HUMAN_REVIEWED` expected-remediation labels
  (none were added this commit — see "Human-reviewed remediation labels" under
  "Remediation metrics" above) — every remediation metric is mechanical
  against the production contract itself, not scored against a human-authored
  expected `actionType`/`target`. The jurisdiction remediation inversion rate
  is diagnostic only with no CI threshold, and none of the remediation metrics
  score the free-form `action` prose.

## Matcher correction (December 2026)

`computeDelta()` used to split an unchanged issue when a family keyword such
as "scope" appeared in only one of its two descriptions. Issues with the same
category are now always compared. Every pair the old matcher matched in the
saved v5-v8 runs still matches.

The frozen history in `EXPERIMENTS.md` and the saved runs keep their original
numbers. The table below recomputes the same saved outputs with the corrected
matcher, with no API calls. Don't compare an old-matcher value with a
new-matcher value.

| Run | Verdict accuracy | Issue-level consistency, recorded | Issue-level consistency, recomputed | Matched-issue F1, old to new |
|---|---|---|---|---|
| v5 baseline | 56.7% (34/60), unchanged | 0.8% (1/120) | 2.5% (3/120) | 41.4% to 46.7% |
| v6 | 75.0% (45/60), unchanged | 0% (0/120) | 0% (0/120) | 41.1% to 45.6% |
| v7 | 75.0% (45/60), unchanged | 1.7% (2/120) | 2.5% (3/120) | 45.5% to 48.8% |
| v8 first run (confounded) | 70.0% (42/60), unchanged | 39.6% (38/96) | 55.2% (53/96) | 56.2% to 72.7% |
| v8 clean rerun | 76.7% (46/60), unchanged | 31.7% (38/120) | 38.3% (46/120) | 54.5% to 64.0% |

Verdict accuracy compares each predicted verdict with the expected one and
never uses the matcher. Verdict pairwise, missing-document set, and
verdict/severity consistency don't use it either, and recompute to the same
values. Evidence-reference consistency does use it, but these runs predate
evidence references.
