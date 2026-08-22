# Eval Experiment History — v5 → v8

This is a frozen record of the four rounds of prompt calibration run against
`lib/ai/reviewer.ts` using the Phase 1 eval harness (`lib/eval/`,
`scripts/run-eval.ts`, `evals/cases/`). It documents what was tried, what the
harness measured, and why experimentation stopped at `v8`. **This document is
historical** — it describes runs already made, not a plan for future runs.
See `evals/README.md` for full metric definitions and caveats; this document
does not redefine any metric, only reports numbers using those definitions.

**This is documentation only.** No prompt, schema, or case-file change is
made by this document, and no run described here was made or re-run while
writing it.

## Benchmark shape

- 12 hand-authored synthetic cases in `evals/cases/`, spanning all 9
  production review profiles (`building-adu`, `building-new-construction`,
  `building-remodel-addition`, `electrical`, `plumbing`, `mechanical`,
  `zoning`, `grading`, `generic`) — 1-2 cases per profile.
- Each case is run 5 times (`repeatsPerCase: 5`) at `temperature: 0` against
  the **same inputs**. **These 5 repeats are correlated, repeated
  observations of the same case, not independent benchmark examples.** A run
  therefore covers 12 cases × 5 repeated observations = 60 correlated
  observations, never described here as "60 examples" or "60 independent
  samples."
- Every run below called the real production pipeline (`selectProfile()` +
  `runReview()`) against the live Anthropic API — none were `--mock` runs.

### `HUMAN_REVIEWED` — what it does and does not mean

Every judgment-dependent expected label in `evals/cases/` (all 12 verdicts,
plus 3 missing-doc labels that require interpreting the scope of work) is
tagged `HUMAN_REVIEWED`: the repo owner manually checked each label against
the case's synthetic inputs, the selected review profile, and Counterparty's
documented review/verdict semantics, and confirmed or corrected it. **This is
the repo owner's own internal review against this project's own documented
process — it is explicitly not professional or certified plan-checker ground
truth, and not third-party or externally validated.** Treat every accuracy
number below as measuring agreement with that internal review, not with any
outside authority. See `evals/README.md` → "Case labeling status" for the
full definition.

## Run table

| Run | Run ID | Prompt | Verdict accuracy | Production-validation success | Missing-doc F1 (micro) | Verdict pairwise consistency | Missing-doc set consistency | Verdict/severity consistency | Issue-level consistency (mean) |
|---|---|---|---|---|---|---|---|---|---|
| v5 baseline | `8caa2f4a-85ad-41c3-9bef-8961982766b6` | v5 | 56.7% (34/60) | 100% (60/60) | 100% (65/65) | 96.7% (116/120)† | 100% (120/120)† | 98.3% (59/60)† | 0.8% (1/120)† |
| v6 | `215732fc-c74e-4dbb-a85d-33729c8ee05c` | v6 | 75.0% (45/60) | 100% (60/60) | 100% (65/65) | 100% (120/120) | 100% (120/120) | 100% (60/60) | 0% (0/120) |
| v7 | `fe0707da-08a8-488d-8ca7-a2dfa0f6350e` | v7 | 75.0% (45/60) | 100% (60/60) | 100% (65/65) | 100% (120/120) | 100% (120/120) | 100% (60/60) | 1.7% (2/120) |
| v8 FIRST run — **CONFOUNDED, do not cite as v8 result** | `4a035512-9d69-4625-817b-0f9c46c85dae` | v8 | 70.0% (42/60)‡ | 82% (49/60)‡ | 100% (43/43)‡ | 93.75% (90/96)‡ | 100% (96/96)‡ | 100% (49/49)‡ | 39.6% (38/96)‡ |
| v8 CLEAN rerun — **the real v8 result** | `e7bc25d1-4788-48d6-8050-89ca8a246569` | v8 | 76.7% (46/60) | 100% (60/60) | 100% (65/65) | 96.7% (116/120) | 100% (120/120) | 100% (60/60) | 31.7% (38/120) |

† v5's original run only recorded the single blended pre-decomposition
consistency metric (1% = 1/120, labeled "Mean cross-run consistency" in the
run's `.md` output, computed under the same logic that later became
`issueLevelConsistency`). The `verdictPairwiseConsistency` /
`missingDocSetConsistency` / `verdictSeverityConsistency` /
`issueLevelConsistency` decomposed metrics shown for v5 above were computed
**after the fact**, via `scripts/reanalyze-baseline.ts` reading the frozen
`8caa2f4a-...json` run artifact (no live API call, source file unmodified) —
see `evals/results/8caa2f4a-85ad-41c3-9bef-8961982766b6.decomposed-consistency.json`.
They were not present in the original v5 run output and are reported here as
a later re-analysis of the same frozen data, not a re-run.

‡ v8's first run is confounded — see "The confounded v8 first run" below.
Its numbers are included in this table only for the historical record and
must never be read as "v8's accuracy." Its missing-doc F1 of 100% is also
computed over a smaller denominator (43 valid-repeat instances instead of
65) because 11/60 repeats failed production validation and contributed no
missing-doc prediction at all.

**Read every missing-doc F1 number above with the caveat from
`evals/README.md`**: `buildUserMessage()` hands the model a pre-computed
"Not yet confirmed" document list for most cases, so this metric is
primarily a pipeline-propagation check (does the model correctly echo back
data it was already given), not evidence of independent document-
understanding or reasoning accuracy. A 100% F1 across all five real runs
here reflects that the propagation path never broke — it does not mean the
model independently inferred which documents were required.

## What each version changed, and its verdict-error pattern

### v5 (baseline) — systematic over-severity

No intervention yet; this run establishes the baseline. Verdict accuracy was
56.7% (34/60). The confusion matrix showed two distinct over-severity
patterns:

- 15 of 20 `LIKELY_APPROVE`-expected repeats were predicted `CONDITIONAL`.
- 11 of 30 `CONDITIONAL`-expected repeats were predicted `LIKELY_REJECT`.

Both errors point the same direction: the model was systematically
escalating verdicts beyond what the expected label called for. Root-causing
the second pattern (`CONDITIONAL` → `LIKELY_REJECT`) led directly to the v6
intervention.

### v6 — fixed missing-document severity inflation

**Intervention:** the prompt's severity-calibration guidance was changed so
that a genuinely-absent required document is classified `MAJOR`, not
`CRITICAL`, unless the scope of work independently establishes an actual
code violation on its own facts. Before this change, the model was treating
"document not yet submitted" as grounds for automatic rejection, which is
not how the documented verdict logic (`CRITICAL` → `LIKELY_REJECT`) is
supposed to work for a correctable, resubmission-style gap.

**Result:** verdict accuracy jumped to 75.0% (45/60), a 18.3-point gain over
v5. The confusion matrix confirms exactly the mechanism: all 30
`CONDITIONAL`-expected repeats are now correctly predicted `CONDITIONAL` (the
11 `CONDITIONAL` → `LIKELY_REJECT` errors from v5 are fully resolved), and
all 10 `LIKELY_REJECT`-expected repeats remain correct. The 15
`LIKELY_APPROVE` → `CONDITIONAL` errors from v5 are **unchanged** — this
intervention targeted the missing-document severity path specifically and
did not touch whatever was causing the "complete docs" over-flagging (see
v8 below). This was the single largest verdict-accuracy gain across the
whole v5→v8 arc.

### v7 — targeted unsupported-hypothetical escalation; null verdict-level result

**Intervention:** added prompt guidance instructing the model not to raise
an issue (at any severity) purely because it identified an applicable code
requirement it could not confirm compliance with — i.e., reasoning of the
form "if [unconfirmed condition] is true, then [code requirement] is
violated" should not by itself produce a MAJOR/CRITICAL issue.

**Result:** verdict accuracy held exactly at 75.0% (45/60) — the confusion
matrix is byte-for-byte identical to v6's. This is a genuine **null result at
the verdict level**, not a wash: issue-level consistency ticked up from 0%
(0/120) to 1.7% (2/120), consistent with the intervention reducing spurious
MAJOR-issue counts in some repeats. But the production verdict rule is
zero-tolerance (`CONDITIONAL` requires only *one* MAJOR issue — see
`buildSystemPrompt()`'s "Verdict logic" section), so trimming a case's issue
count from, say, 2 MAJORs to 1 MAJOR does not flip its verdict; only
reaching *zero* MAJOR/CRITICAL issues would. v7's intervention did not push
any case's issue count all the way to zero, so no verdict changed. This
explains why a real, measurable underlying improvement produced no
verdict-accuracy movement at all.

### v8 — `reviewChecks` field: real semantic-separation gain, marginal verdict-accuracy gain

**Intervention:** introduced a new `reviewChecks` output field, structurally
separate from `issues`, to hold non-blocking plan-check verification items
(code requirements whose compliance can't be confirmed from metadata-only
input, or plausible-but-unconfirmed conditions). `reviewChecks` entries
cannot carry a `severity` field and are never read by the verdict-gating
logic — only `issues` feeds the verdict. This directly targets the failure
mode v5/v6/v7 shared: the model conflating confirmed deficiencies with
merely-plausible-but-unconfirmed concerns inside the single `issues` array.

**Result (clean run, `e7bc25d1-...`):** verdict accuracy 76.7% (46/60), only
1.7 points over v6/v7's 75.0% — a real but marginal gain at the verdict
level. The bigger, more clearly attributable effect of this intervention is
on issue-level consistency, which rose from 0-2% (v6/v7) to 31.7% (38/120):
separating confirmed-fact issues from unconfirmed-verification items made
the model's structured output measurably more self-consistent across
repeats, even though that gain mostly did not translate into additional
correct verdicts. Verdict pairwise consistency also dropped slightly from
100% to 96.7% (116/120) — a new, small source of verdict-level repeat
disagreement worth noting even though it doesn't show up as an accuracy
regression here.

**Residual errors are concentrated in 3 specific cases**, all
`LIKELY_APPROVE`-expected "complete docs" cases: `adu-complete-docs`,
`electrical-panel-upgrade-complete`, and `new-construction-complete-docs`.
Per-case verdict accuracy for these three:

| Case | v5 | v6 | v7 | v8 clean |
|---|---|---|---|---|
| `adu-complete-docs` | 0% | 0% | 0% | 20% (1/5) |
| `electrical-panel-upgrade-complete` | 0% | 0% | 0% | 0% |
| `new-construction-complete-docs` | 0% | 0% | 0% | 0% |

These three cases account for all 14 of the confusion matrix's
`LIKELY_APPROVE` → `CONDITIONAL` misclassifications in the v8-clean run.
This has been a stable, well-diagnosed failure mode across every prompt
version tested (v5 through v8): given a submission with genuinely complete
documentation, the model still tends to manufacture at least one MAJOR-level
issue rather than returning `LIKELY_APPROVE`. `reviewChecks` made a small
dent in one of the three cases (`adu-complete-docs`) but left the other two
untouched.

## Why experimentation stopped at v8

- **Diminishing returns.** v5→v6 gained 18.3 points. v6→v7 gained 0 points
  at the verdict level (despite a real underlying issue-count improvement).
  v8 gained 1.7 points. Each successive targeted intervention produced a
  smaller verdict-level effect than the one before it.
- **The remaining failure mode is narrow and already diagnosed, not
  open-ended.** All residual verdict errors as of v8 concentrate in 3 of 12
  cases, all sharing the same shape (complete-documentation submissions the
  model still over-flags). This is a specific, bounded problem, not a
  diffuse one requiring further open-ended prompt search.
- This is a deliberate stopping point, not an oversight or an abandoned
  effort — see `docs/TASKS.md` for the corresponding task-tracking entry.

## The confounded v8 first run

The first v8 run (`4a035512-9d69-4625-817b-0f9c46c85dae`) added the
`reviewChecks` field to the response schema without raising `max_tokens`
past its then-current value of 2048. Adding the new field increased typical
response length enough that 11 of 60 repeats were truncated mid-JSON and
failed `validateAndNormalize()` (production-validation success dropped to
82%, 49/60). Those 11 failed repeats contributed `INVALID` verdict
predictions (never counted as correct) and were excluded entirely from the
missing-doc F1 denominator (43 instead of 65). The resulting headline verdict
accuracy of 70.0% (42/60) is an artifact of this truncation, not a real
measurement of v8's prompt behavior — some of those 11 failures might have
been correct verdicts had they not been truncated, and some might not have
been. **`max_tokens` was raised to 4096 and the run repeated
(`e7bc25d1-4788-48d6-8050-89ca8a246569`), which is the only run that should
ever be cited as "v8's result."** This first run is kept in
`evals/results/` and referenced here strictly as a historical record of a
known-confounded run, not as data about v8's actual behavior.

## The `gitSha` caveat

Every run's metadata records a `gitSha`. Checking all 5 real runs above, the
recorded `gitSha` is identical across every one of them:
`b8a5bc2541e31c1db918cc3ae8d589d903523e58` — the same commit that is `git
HEAD` as of this writing. This is not a data error: none of the v6, v7, or
v8 prompt edits to `lib/ai/reviewer.ts` were committed to git incrementally
as each version was tested — they were made and tested directly in the
working tree, with `PROMPT_VERSION` bumped in source but never committed
per-version. **This means `gitSha` does not uniquely identify which prompt
text actually produced a given run's numbers** — five runs recording five
different `promptVersion` values all point at the same commit. The
`promptVersion` field in each run's metadata (and the "Prompt" column in the
run table above) is the only reliable way to distinguish which prompt
revision produced which run; do not use `gitSha` for that purpose for any of
these 5 runs.

## Scope note: pre-methodology runs excluded

Two additional files exist under `evals/results/` — `1f7b4e7c-...` and
`b9bdae83-...` — predating the 12-case, `HUMAN_REVIEWED`, methodology-
consistent benchmark described above (fewer/earlier cases, pre-dating the
current case-labeling process). They are not part of the v5→v8 experiment
history and are intentionally excluded from this document and from
`evals/EXPERIMENTS.summary.json`.
