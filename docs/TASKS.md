# Tasks — Counterparty

## Phase 0 — Migration from CRM shell

- [ ] Delete CRM routes: `/counterparties/**`, `/deals/**`
- [ ] Delete CRM components: `notes-section.tsx`
- [ ] Delete CRM server actions: `lib/actions/notes.ts`
- [ ] Update `components/nav-links.tsx`: replace CRM links with Submissions
- [ ] Update Prisma schema: drop CRM models and enums, add new models
- [ ] Run Prisma migration (destructive reset — dev only, no production data)
- [ ] Rewrite dashboard page shell (remove CRM stat cards, placeholder for new stats)

## Phase 1 — Submissions CRUD

- [ ] Submission list page (`/submissions`): table with title, permit type, project type, status, latest verdict, date
- [ ] New submission form (`/submissions/new`): title, address, jurisdiction, permit type, project type, scope of work
- [ ] Create submission server action (`lib/actions/submissions.ts`)
- [ ] Submission detail page (`/submissions/[id]`): scope of work display, status badge, review history section (placeholder)
- [ ] Edit scope of work: inline edit or edit page for scope of work field

## Phase 2 — AI Review Engine

- [ ] Install `@anthropic-ai/sdk`, add `ANTHROPIC_API_KEY` to env
- [ ] Write `lib/ai/reviewer.ts`: build prompt, call Claude, parse structured JSON response
- [ ] Write `lib/actions/review.ts` server action: validate submission, call reviewer, persist Review + ReviewIssues in transaction, update submission status
- [ ] "Request Review" button on submission detail page
- [ ] Display review result: verdict badge, summary text, issues grouped by severity (Critical → Major → Minor), missing docs list
- [ ] Review history: all past reviews shown in reverse order with revision number and date

## Phase 3 — Dashboard

- [ ] Stat cards: total submissions, submissions needing revision (NEEDS_REVISION), critical issues flagged across all active submissions
- [ ] Recent submissions table: title, latest verdict, status, last updated
- [ ] Empty state: prompt to create first submission

## Phase 4 — Polish

- [ ] Loading states on review request (button disabled + spinner while AI call is in flight)
- [ ] Error state if AI review fails (user-facing message, retry available)
- [ ] Disclaimer on all review output: "AI-generated review — citations are approximate. Verify requirements with your local authority."
- [ ] Empty states for all list views
- [ ] Submission status transitions: auto-update status based on verdict (REVIEWED → NEEDS_REVISION if any CRITICAL issues)
- [ ] Responsive layout

## Eval Harness

- [x] Phase 1 — `lib/eval/` harness (runner, metrics, formatter), `scripts/run-eval.ts` CLI (`npm run eval`), `evals/cases/` (originally 6 provisional/example cases, later expanded and human-reviewed — see below), `evals/README.md`. Measures verdict accuracy, missing-doc P/R/F1, production-validation success rate, cross-run consistency against the production `runReview()` pipeline. No DB writes, no prompt/model changes.
- [x] Phase 1 fix pass — reclassified a mislabeled `remodel-wall-removal` missing-doc label to `PROVISIONAL_NOT_HUMAN_REVIEWED`; renamed "schema validity" → "production-validation success rate" throughout `lib/eval/`, `evals/README.md`, and tests to stop overstating raw structured-output reliability; changed insufficient-data consistency from a misleading defaulted `1`/100% to `null`/N/A (run- and case-level); added `lib/eval/__tests__/runner.test.ts`; clarified in `evals/README.md` what missing-doc P/R/F1 and consistency actually measure and that repeats are correlated observations, not independent samples; added raw counts alongside percentages in the Markdown summary.
- [x] Added `HUMAN_REVIEWED` to `LabelStatus` (`lib/eval/types.ts`), documented it in `evals/README.md`, and accepted it in `scripts/run-eval.ts`'s case-shape validator — provenance value only, no case files relabeled.
- [x] Expanded `evals/cases/` from 6 to 12 cases, adding zoning, grading, and mechanical coverage (previously absent). Human review of all judgment-dependent expected labels (all 12 verdicts, plus 3 missing-doc labels requiring scope-of-work interpretation) against the selected review profile and Counterparty's documented review/verdict semantics is complete — all now marked `HUMAN_REVIEWED`. The remaining 10 missing-doc labels stay `DERIVED_FROM_PROFILE_RULES` (mechanically derived, not requiring review). No case currently carries `PROVISIONAL_NOT_HUMAN_REVIEWED`.
- [x] Decomposed the single blended cross-run consistency metric into four independent signals (`lib/eval/metrics.ts`, `lib/eval/runner.ts`, `lib/eval/format.ts`, `evals/README.md`): renamed the original `computeDelta()`-based metric to `issueLevelConsistency` (unchanged computation), and added `verdictPairwiseConsistency` (verdict-only pairwise match), `missingDocSetConsistency` (canonicalized missing-doc exact-set pairwise match), and `verdictSeverityConsistency` (per-repeat internal check of a repeat's verdict against its own issue severities under the documented production mapping in `buildSystemPrompt()`). Added `scripts/reanalyze-baseline.ts` to recompute all four metrics from an already-persisted run's JSON with no live API calls, writing a separate `<runId>.decomposed-consistency.json` artifact rather than mutating the original. No prompt/schema/DB changes.
- [x] Prompt v8 — added a `reviewChecks` output field (`lib/ai/reviewer.ts`) to separate fact-grounded deficiencies (`issues`, unchanged verdict-gating semantics) from non-blocking plan-check verification items (`reviewChecks`, structurally cannot carry a severity and is not read anywhere verdict is validated). Follows failure analysis of v5/v6/v7 prompt-only interventions, which plateaued at 75% verdict accuracy because the model conflated confirmed deficiencies with unconfirmed verification items inside `issues`. Benchmarked against the live model: first run was confounded by `max_tokens` truncation (2048 too low once `reviewChecks` was added — 11/60 repeats failed production validation); `max_tokens` raised to 4096 and rerun clean, giving 76.7% verdict accuracy (46/60) with 100% production-validation success. See `evals/EXPERIMENTS.md` for the full run-by-run history and confounded-run caveat.
- [x] v5→v8 model-eval experimentation arc closed deliberately; it was not an oversight. Diminishing returns across v6→v7→v8 (+18.3pts, +0pts, +1.7pts respectively) left the remaining verdict errors concentrated in a narrow, already-diagnosed failure mode (3 of 12 "complete docs" `LIKELY_APPROVE` cases) rather than an open-ended problem. No v9/v10 is planned. See `evals/EXPERIMENTS.md`.
- [x] Active production reviewer reconstructed to `v7r` (`PROMPT_VERSION` in `lib/ai/reviewer.ts`). v8's `reviewChecks` field remains intact rather than having been discarded: it stays a completed experiment in git history (commit `41c24d7`) and documented in `evals/EXPERIMENTS.md`. `v7r` removes `reviewChecks` from the active output contract while keeping the v6/v7 severity-calibration lessons: missing-doc concerns classified MAJOR not CRITICAL, unsupported-hypothetical reasoning capped at MINOR, and attached-document-content uncertainty capped at MINOR. No further prompt-version optimization (no v9) is planned.
- [ ] Phase 2 — expand case set beyond 12 cases for deeper per-profile coverage, add `mustFlagCategories` issue-category detection, prompt-v2/model-variant comparison mode, concurrency, baseline regression-check CLI

## Review Job Queue (async worker)

- [x] `ReviewJob` Prisma model + migration (`review_jobs` table, `ReviewJobStatus` enum: QUEUED/RUNNING/SUCCEEDED/FAILED/DEAD_LETTER)
- [x] Idempotent enqueue (`enqueueReviewJob()`, unique `idempotencyKey`) plus an active-job precheck to prevent duplicate concurrent jobs per submission
- [x] Atomic job claim (`claimNextReviewJob()`) via `FOR UPDATE SKIP LOCKED`, single-statement CTE + UPDATE
- [x] Retry/backoff/dead-letter lifecycle (`failReviewJob()`): exponential backoff capped at 15 minutes, bounded attempts, `DEAD_LETTER` on exhaustion, `FAILED` for non-retryable errors
- [x] SERIALIZABLE persistence transaction (`lib/reviews/persist-review.ts`): Review + ReviewIssue + Submission status + ReviewJob `SUCCEEDED` committed atomically, with P2034 retry to protect revisionNumber allocation
- [x] Stale RUNNING-job recovery (`recoverStaleReviewJobs()`, 45-minute threshold) and ownership fencing (job id + lockedBy + attempts) so a superseded worker can't commit a reclaimed job
- [x] Polling worker process (`lib/jobs/review-worker.ts`, `scripts/review-worker.ts`, `npm run worker`): single-concurrency loop, graceful shutdown on SIGINT/SIGTERM
- [x] Railway deployment of the worker process
- [x] `requestReview()` cut over from synchronous inline review to enqueue-and-return (commit `7a23ac1`)
- [x] Client-side polling UI (`ReviewJobStatusView`, `getReviewJobStatus()`) so a completed review appears automatically without a manual page refresh (commit `9daa567`)
- [x] Verified in dev and in production (Vercel + Supabase + Railway)

- [x] Evidence grounding contract (`lib/ai/reviewer.ts`, `PROMPT_VERSION` `v7r-evidence`): a deterministic per-call `EvidenceItem` catalog built from scope facts, artifact metadata/labels, and document-coverage status; every model-generated issue must cite `evidenceRefs` from that catalog or the whole review fails and retries — no fabricated/ungrounded citations reach the UI.
- [x] Persist + display resolved evidence: `ReviewIssue.evidence` (Json, `@default("[]")`, migration `add_review_issue_evidence`) stores the resolved `EvidenceItem[]` snapshot per issue, resolved from the same in-memory catalog `runReview()` validated against (never rebuilt from later DB state). Rendered as a small "Evidence" disclosure under each issue card (`app/(dashboard)/submissions/[id]/page.tsx`, `lib/reviews/format-evidence.ts`); historical rows with no evidence render nothing extra.
- [x] Evidence grounding eval instrumentation (`lib/eval/`): evidence coverage, evidence refs per issue, and evidence-reference consistency (Jaccard-set agreement across issue-level-consistency's matched issue-pairs) added to `CaseMetrics`/`EvalMetrics` and both the JSON and Markdown eval outputs; grounding-validation-failure rate classified from `validateAndNormalize()` error messages. Eval-harness-only change — no changes to `lib/ai/reviewer.ts`, persistence, UI, or the worker. Grounding precision/recall against ground truth remains unmeasured (no human evidence labels exist yet). See `evals/README.md` "Evidence grounding metrics".
- [x] Added `matchedIssueF1`/`matchedIssueJaccard` partial-credit metrics (`lib/eval/metrics.ts`) alongside the unchanged strict `issueLevelConsistency`, after a real benchmark run showed the strict all-or-nothing metric collapsing from 40% to 2% as mean issues/repeat rose post-grounding, even though underlying issue overlap barely moved — reuses the same `matchIssuePairs()`/`computeDelta()` matcher, no reviewer/prompt/persistence/UI changes. See `evals/README.md` "Matched-issue overlap metrics".
- [x] Versioned execution / source provenance (`8f638db`, `7b33e93`, `4de2c84`): `Review` now persists `reviewProfileId`/`reviewProfileVersion` (alongside the existing `modelVersion`/`promptVersion`), threaded through from the actual `selectProfile()` result at execution time rather than re-derived at persistence time; `REVIEW_PROFILES_VERSION` (`lib/ai/review-profiles.ts`) is one shared `"v1"` constant for the whole profile set, bumped on any profile-content change. Submission detail page gained a "Review details" line (Model / Prompt / Profile / Generated); historical reviews with `null` profile fields show "Not recorded", not a guess. `PROMPT_VERSION` convention documented in `lib/ai/reviewer.ts`: bump on prompt wording, structured output contract, or evidence-catalog semantics/representation changes — this is why no separate `reviewerVersion`/`evidenceCatalogVersion` fields exist. Grounded `ReviewIssue.evidence` stays clearly separate from this execution metadata. Unverified `codeReference` relabeled "Suggested code reference · Unverified" on both the submission detail page and the printable report page, visually separated from the Evidence disclosure; the compare view never rendered `codeReference` and was left untouched. See `docs/TECHNICAL_WRITEUP.md` "Review Provenance".
- [x] Cached PDF text extraction (`aa56357`): `lib/documents/extract-pdf.ts` (`pdfjs-dist`, text-layer only, no OCR) extracts page/chunk text from PDF artifacts, chunked to ~800 chars/chunk; `lib/documents/ensure-artifact-extraction.ts` caches the result on a new `ArtifactExtraction` model (Prisma migration), keyed by `artifactId`, re-extracted only on parser-version change; non-PDF artifacts short-circuit to `UNSUPPORTED_MIME_TYPE` without downloading. Worker-only wiring (`lib/jobs/process-review-job.ts`) — no reviewer/prompt/UI changes in this commit.
- [x] Ground reviews in document excerpts (`302fc54`): added `DOCUMENT_EXCERPT` to `EvidenceItem.type` (`lib/ai/reviewer.ts`) and optional `ArtifactMeta.extractedPages`; `buildDocumentExcerptItems()` deterministically selects whole cached chunks in `(artifact, page, chunk)` order under a 12,000-character total budget per review call, stopping entirely at the first chunk that would exceed the remaining budget; excerpt ids are `excerpt:<artifactId>:p<pageNumber>:c<chunkIndex>`. `PROMPT_VERSION` bumped to `v7r-evidence-docs`. `lib/jobs/process-review-job.ts` threads each artifact's cached `SUCCEEDED` extraction onto `ArtifactMeta.extractedPages`. No schema change (evidence stays `Json`); eval fixtures unaffected by default (no `artifactId`/`extractedPages` → zero excerpt items).
- [x] Add document evidence evaluation: `DOCUMENT_EXCERPT` evidence now renders in the submission detail page's Evidence disclosure (`lib/reviews/format-evidence.ts`'s `VALID_EVIDENCE_TYPES`/`formatEvidenceForDisplay()`, `app/(dashboard)/submissions/[id]/page.tsx`'s `IssueEvidence`) — source/page label plus the excerpt text in a quote-style block, distinct from issue `description` prose and from the separate "Unverified" `codeReference` styling; the three original evidence types render unchanged. The printable report page does not render the Evidence disclosure at all today (only `codeReference`) — extending it stays future work, not done here. Added `expected.issueEvidence` (`ExpectedIssueEvidenceLabel[]`, `lib/eval/types.ts`) — an optional, additive evidence-label schema reusing the existing `LabelStatus` enum — plus `computeEvidenceLabelGrounding()`/`aggregateEvidenceLabelGrounding()` (`lib/eval/metrics.ts`) for human-reviewed evidence precision/recall/F1, wired into `lib/eval/runner.ts`/`lib/eval/format.ts`. 3 of the 12 eval cases got hand-authored candidate labels (one backed by a small synthetic `extractedPages` fixture) — all `PROVISIONAL_NOT_HUMAN_REVIEWED`; the metric structurally excludes non-approved labels, so it reports "not measured" everywhere until a human reviews and promotes at least one label. No reviewer/prompt/schema/worker changes. See `evals/README.md` "Evidence-label grounding (human-reviewed)".
- [x] Human review and promotion of the 3 candidate `expected.issueEvidence` labels is complete (commits `5c22ddc`, `08043d5`, `b93661e`). The original `electrical-panel-upgrade-complete` candidate was found too dependent on generic reviewer-prompt behavior rather than fixture-specific facts and was replaced with a new candidate on `mechanical-furnace-ac-missing-combustion-air` ("Combustion Air Calculation") before final approval. All 3 labels (`grading-retaining-wall-major-gaps`, `adu-missing-two-docs`, `mechanical-furnace-ac-missing-combustion-air`) are now `HUMAN_REVIEWED`. A real-model labeled-subset run followed (3 cases × 3 repeats, 9 live Anthropic calls), producing this codebase's first real evidence precision/recall/F1 measurement: only 1 of the 3 labels matched an actual issue in any repeat, leaving a single scoreable instance (precision 25%, recall 0%, F1 0%) — too small a sample to support any broad conclusion about evidence-grounding quality. No further paid eval was pursued at that point, specifically to avoid overfitting conclusions to one tiny sample.

**Next up:** the first unaddressed item after Evidence Grounding and CI in this file's own ordering is the top of the Backlog (V2+) list: "File and PDF uploads (plans, photos, specs) — AI reviews actual documents".

## CI

- [x] Added GitHub Actions CI (`.github/workflows/ci.yml`, commit `ca24905`), running on pull requests and pushes to `main` on Node `22.11.0`. Fixed the two pre-existing `react-hooks/set-state-in-effect` lint violations first (commit `484d0e2`) so full-project lint is clean. Lint, typecheck (`tsc --noEmit`), unit tests (`vitest run`), Prisma schema validation (`prisma validate`), the eval harness mock smoke test (`npm run eval -- --mock --repeat 1`), and the Next.js build now all gate CI. The workflow uses zero real secrets (fake, non-routable placeholder DB/Supabase env values only) and makes no paid Anthropic calls and no live Supabase calls.
- [ ] Known gap: real Postgres `FOR UPDATE SKIP LOCKED` job-claim concurrency behavior is not currently exercised by the standard GitHub CI workflow. It has prior DEV/manual verification from earlier phases (see "Review Job Queue" above); this gap is specifically about standard CI coverage, not a claim that it has never been checked.
- [ ] Known gap: migration bootstrap (`prisma migrate deploy`) against an ephemeral Postgres instance is not currently exercised by the standard GitHub CI workflow.

## Backlog (V2+)

- [ ] File and PDF uploads (plans, photos, specs) — AI reviews actual documents
- [ ] Jurisdiction-specific checklists (pre-load known local requirements)
- [ ] Export review summary as PDF
- [ ] Team/workspace access for multiple users
- [ ] Saved scope of work templates for common project types
- [ ] Hyperlinked code references
- [ ] API access for permit expediters

## Done

- [x] Next.js 16 scaffold, Tailwind, shadcn/ui, Prisma, Supabase Auth
- [x] Workspace + User + WorkspaceMember bootstrap on signup
- [x] Dashboard shell with sidebar nav, sign-out
- [x] Supabase Auth SSR: login, signup, middleware, callback
- [x] Rewrite product direction: CRM → permit review AI simulator
- [x] Rewrite PRD, Architecture, Tasks for new direction
