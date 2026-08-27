# Technical Reference: Counterparty

## Scope

This document describes the current built system. `docs/ARCHITECTURE.md` is an earlier planning document written before implementation; it does not accurately reflect the built system and should not be used as a reference for the current code.

## Tech Stack

- **Framework:** Next.js 16 (App Router): server components, server actions, file-based routing
- **Language:** TypeScript: end-to-end type safety across server and client
- **UI:** React 19 + Tailwind CSS + shadcn primitives: utility-first CSS, accessible component base
- **Auth:** Supabase Auth: session cookies validated in Next.js middleware
- **Database:** Supabase Postgres: relational storage for all application data
- **ORM:** Prisma: type-safe DB access, migration support
- **AI:** Anthropic Claude (`@anthropic-ai/sdk`): structured JSON review output at temperature 0
- **Hosting:** Vercel: zero-config Next.js deployment

## System Overview

```
Browser
  └── Next.js App (Vercel)
        ├── App Router: server components read data via Prisma
        ├── Server actions: mutations (submissions, artifacts, templates)
        │     └── requestReview(): enqueues a ReviewJob row, returns immediately
        ├── Client polling component: polls getReviewJobStatus() until the
        │     job reaches a terminal state, then refreshes the page
        ├── Supabase Auth middleware: validates session on every request
        └── Prisma Client ──> Supabase Postgres
                                (Submission, Review, ReviewIssue, Artifact,
                                 SubmissionTemplate, Workspace, ReviewJob)

Review Worker (Railway, `npm run worker`, long-running Node process)
  └── Polls the review_jobs table for QUEUED rows
        └── claimNextReviewJob() ──> processReviewJob()
              └── runReview() ──> Anthropic SDK ──> Claude API
                    └── persists Review + ReviewIssue + Submission status +
                        ReviewJob SUCCEEDED atomically in Postgres
```

Artifact files are referenced via a `storagePath` string field stored in Postgres. The application reads and writes file metadata through Prisma. No OCR or content extraction is performed on uploaded files.

AI review execution is asynchronous: the request that triggers a review and the review's execution happen in two separate processes, described in [Review Job Queue and Worker](#review-job-queue-and-worker) below.

Auth is entirely handled by Supabase Auth. The middleware (`middleware.ts`) validates the session cookie on every protected route. All data access goes through Prisma with a `workspaceId` filter on every query.

## Ownership and Data Scope

All entities belong to a `Workspace`. The relation tree is:

```
User ──< WorkspaceMember >── Workspace
                               ├── Submission ──< Review ──< ReviewIssue
                               │                ──< Artifact
                               └── SubmissionTemplate
```

For the current MVP: one user, one workspace. The workspace is created automatically on first login via `lib/bootstrap.ts`. The `WorkspaceMember` join table is in place so that adding multi-user access in a future version requires only new membership rows and Supabase RLS policies, with no entity schema changes.

Ownership enforcement is at the application layer. Every Prisma query that reads or writes application data includes a `where: { workspaceId }` filter. Supabase RLS is not enforced; the workspaceId filter in application code is the sole ownership boundary in the current version.

## User Flow

1. **Signup / login.** Supabase Auth handles credential creation and session issuance. On first login, `bootstrapWorkspace()` creates a `User`, a `Workspace`, and a `WorkspaceMember` row in a single transaction.

2. **Create a submission.** The user fills in title, address, jurisdiction, permit type, project type, scope of work, and optional reviewer context. A `Submission` row is created with `status: DRAFT`.

3. **Attach artifacts.** The user uploads plan documents, labeling each with a document type from a profile-specific list (e.g., "Dimensioned site plan showing property lines, setbacks, and both structures"). Each file is stored in Supabase Storage; file metadata is persisted as an `Artifact` row linked to the submission.

4. **Request an AI review.** The user clicks "Request Review" on the submission detail page. `requestReview()` checks that no job is already queued or running for the submission, then enqueues a `ReviewJob` row and returns immediately — it does not call the Claude API itself. The page shows a live "Queued" / "Reviewing…" status via client-side polling until the job finishes, then refreshes automatically.

5. **Worker processes the job.** A separate worker process (`npm run worker`, deployed on Railway) claims the queued job, reads the submission and its artifact list, selects a review profile, computes document coverage, builds a structured prompt, and calls the Claude API. See [Review Job Queue and Worker](#review-job-queue-and-worker) for the full mechanics.

6. **Persist review and update status.** The parsed AI response, the derived submission status (`NEEDS_REVISION` if any CRITICAL issue was flagged, `REVIEWED` otherwise), and the job's completion are written to Postgres in a single transaction.

7. **Revise submission.** The user edits scope of work or attaches additional documents. No new `Submission` row is created; revisions are tracked by requesting a new review, which increments the `revisionNumber`.

8. **Compare revisions.** The compare page takes two review revisions and computes a delta: resolved issues, persisted issues, newly introduced issues, and changes to the missing-document list.

9. **Printable report.** Each review revision has a formatted report page that can be printed or saved as a PDF via the browser.

10. **Templates.** Users can save a `SubmissionTemplate` with pre-filled scope language, permit type, project type, and jurisdiction. Selecting a template on the new submission form pre-fills those fields.

11. **Dashboard.** The dashboard aggregates active submission counts, needs-revision counts, open critical issues, and shows recent submissions and reviews.

## Data Model

The schema is in `prisma/schema.prisma`. Key models:

### Submission

```
id              String           @id @default(cuid())
workspaceId     String
title           String
address         String
jurisdiction    String           (free text; AI uses it to set jurisdiction context)
permitType      PermitType
projectType     ProjectType
scopeOfWork     String
reviewContext   String?          (optional: prior objections, focus areas, extra context)
status          SubmissionStatus @default(DRAFT)
createdAt       DateTime         @default(now())
updatedAt       DateTime         @updatedAt
```

### Review (append-only; no updatedAt)

```
id              String        @id @default(cuid())
workspaceId     String
submissionId    String
revisionNumber  Int           (COUNT of prior reviews + 1; unique per submission)

snapshotTitle         String
snapshotScopeOfWork   String
snapshotJurisdiction  String
snapshotPermitType    PermitType
snapshotProjectType   ProjectType
snapshotReviewContext String?
snapshotArtifacts     String[]  (each element is a JSON-serialized artifact object:
                                 { fileName, mimeType, sizeBytes, documentLabel })

modelVersion   String        (e.g. "claude-sonnet-4-6")
promptVersion  String        (see PROMPT_VERSION in lib/ai/reviewer.ts for the current value; bumped when the prompt changes)
rawPayload     Json          (verbatim AI response for auditability and debugging)

verdict        ReviewVerdict
summary        String
missingDocs    String[]

createdAt      DateTime      @default(now())
```

Reviews are immutable. Once created, they are never updated. The snapshot fields capture the full submission state at review time so that the compare page and report page always reflect what the AI actually saw, even if the submission is later edited.

### ReviewIssue

```
id            String        @id @default(cuid())
reviewId      String
severity      IssueSeverity
category      String        (e.g. "Setbacks", "Egress", "Energy Compliance")
description   String
codeReference String?       (best-effort; may be null)
```

### Artifact

```
id            String   @id @default(cuid())
workspaceId   String
submissionId  String
fileName      String
mimeType      String
sizeBytes     Int
storagePath   String   (path reference to Supabase Storage)
documentLabel String?  (user-assigned label matching a profile required-document string)
createdAt     DateTime @default(now())
```

### SubmissionTemplate

```
id            String      @id @default(cuid())
workspaceId   String
name          String
permitType    PermitType
projectType   ProjectType
address       String
jurisdiction  String
scopeOfWork   String
reviewContext String?
createdAt     DateTime    @default(now())
updatedAt     DateTime    @updatedAt
```

### ReviewJob

```
id             String          @id @default(cuid())
submissionId   String
status         ReviewJobStatus @default(QUEUED)
attempts       Int             @default(0)
maxAttempts    Int             @default(3)
availableAt    DateTime        @default(now())
lockedAt       DateTime?
lockedBy       String?
startedAt      DateTime?
completedAt    DateTime?
lastError      String?
idempotencyKey String          @unique
createdAt      DateTime        @default(now())
updatedAt      DateTime        @updatedAt
```

Maps to the `review_jobs` table (`@@map("review_jobs")`). See [Review Job Queue and Worker](#review-job-queue-and-worker) for how these fields are used.

### Enums

```
SubmissionStatus   DRAFT | REVIEWED | NEEDS_REVISION

ReviewJobStatus    QUEUED | RUNNING | SUCCEEDED | FAILED | DEAD_LETTER

PermitType         BUILDING | ELECTRICAL | PLUMBING | MECHANICAL | ZONING | GRADING

ProjectType        REMODEL | ADDITION | ADU | NEW_CONSTRUCTION | DECK_PATIO |
                   FENCE_WALL | POOL | DEMOLITION | OTHER

ReviewVerdict      LIKELY_APPROVE | CONDITIONAL | LIKELY_REJECT

IssueSeverity      CRITICAL | MAJOR | MINOR
```

## Key Routes

- `/login`: email/password sign in
- `/signup`: account creation
- `/dashboard`: stat cards, needs-attention table, recent submissions and reviews
- `/submissions`: paginated submission list with status, permit type, review count
- `/submissions/new`: create submission form with optional template pre-fill
- `/submissions/[id]`: submission detail (scope, artifacts, full review history, issue list)
- `/submissions/[id]/edit`: edit submission scope, permit type, project type, and reviewer context
- `/submissions/[id]/compare`: side-by-side diff of two review revisions
- `/submissions/[id]/report`: formatted printable report for one review revision
- `/submissions/templates`: template list with search and sort

## Key Files

- `middleware.ts`: session validation on all protected routes
- `lib/db.ts`: Prisma client singleton
- `lib/bootstrap.ts`: idempotent workspace creation on first login
- `lib/workspace.ts`: `getWorkspaceId(userId)` helper
- `lib/supabase/server.ts`: Supabase Auth server-side client
- `lib/supabase/client.ts`: Supabase Auth browser client
- `lib/actions/submission.ts`: server actions for create and update submission
- `lib/actions/artifact.ts`: server actions for upload and delete artifact
- `lib/actions/review.ts`: server action to enqueue a review job, active-job precheck, job-status read for polling
- `lib/actions/template.ts`: server actions for create, update, and delete template
- `lib/ai/reviewer.ts`: Claude API call, prompt builders, JSON parsing
- `lib/ai/review-profiles.ts`: permit-type-specific review profiles
- `lib/ai/document-coverage.ts`: coverage computation and missing-doc canonicalization
- `lib/ai/review-delta.ts`: revision comparison and delta computation
- `lib/jobs/review-jobs.ts`: enqueue, atomic claim, fail/retry/dead-letter, stale-job recovery
- `lib/jobs/process-review-job.ts`: runs one claimed `ReviewJob` through `runReview()` and persistence
- `lib/jobs/review-worker.ts`: single-concurrency polling loop used by the worker process
- `scripts/review-worker.ts`: worker process entrypoint (`npm run worker`)
- `lib/reviews/persist-review.ts`: shared SERIALIZABLE persistence transaction (Review + ReviewIssue + Submission status, with or without completing a ReviewJob)
- `lib/reviews/poll-status.ts`: pure helpers for the client-side polling component
- `app/(dashboard)/submissions/[id]/_components/review-job-status.tsx`: client component that polls job status until it reaches a terminal state
- `prisma/schema.prisma`: full data model
- `prisma/seed.ts`: demo data seed script (`npm run db:seed`)

## AI Review Pipeline

This pipeline runs inside `processReviewJob()` on the review worker, not inline in the request that triggers a review. See [Review Job Queue and Worker](#review-job-queue-and-worker) for how a review request reaches this point.

### 1. Input assembly

`processReviewJob()` (`lib/jobs/process-review-job.ts`) reads the target `Submission` row including the full artifact list (fileName, mimeType, sizeBytes, documentLabel). These are passed to `runReview()` in `lib/ai/reviewer.ts`.

### 2. Review profile selection

`selectProfile(permitType, projectType)` in `lib/ai/review-profiles.ts` returns one of eight profiles:

- `building-adu`, `building-new-construction`, `building-remodel-addition` (BUILDING permit, by project type)
- `electrical`, `plumbing`, `mechanical`, `zoning`, `grading` (by permit type)
- `generic` (fallback for BUILDING + unrecognized project type)

Each profile contains:
- `displayName`: human-readable label injected into the system prompt
- `requiredDocuments[]`: ordered list of expected document labels for this permit type
- `focusAreas[]`: key review concerns surfaced in the prompt
- `reviewerGuidance`: permit-type-specific instruction appended to the system prompt

Profiles drive both the document coverage computation and the system prompt. Using profiles instead of a single generic prompt improves review accuracy by giving the model jurisdiction- and permit-type-appropriate instructions.

### 3. Document coverage computation

`computeCoverage(profile.requiredDocuments, artifacts)` in `lib/ai/document-coverage.ts` classifies each required document into one of four buckets:

- **covered**: at least one artifact has a `documentLabel` that exactly matches the required-document string
- **likelyCovered**: implied by a confirmed bundle label (e.g., "Full architectural plan set" implies individual plan sheets)
- **uncovered**: no direct label match and no bundle implication
- **unlabeled**: artifacts present but without a document label

The output is passed to the prompt builder so the AI knows exactly what documentation is confirmed, implied, or missing before it starts its review.

### 4. Prompt construction

`buildSystemPrompt()` produces a system prompt that:
- Sets the model's role as a residential plan checker for the given jurisdiction and permit type
- Injects the review profile's display name, focus areas, and reviewer guidance
- Provides the required JSON response schema with verdict, summary, missingDocs, and issues
- Defines severity levels and the verdict logic rules (LIKELY_REJECT requires at least one CRITICAL issue, CONDITIONAL requires at least one MAJOR with no CRITICAL, LIKELY_APPROVE requires neither)
- Instructs the model not to list confirmed or likely-covered documents in missingDocs

`buildUserMessage()` produces the user turn with:
- Project title, address, jurisdiction, permit type, project type
- Full scope of work
- Optional reviewer context from the applicant
- The full document coverage manifest (confirmed, likely covered, not confirmed, unlabeled)

### 5. Claude API call

```
model:       REVIEW_MODEL env var (defaults to "claude-sonnet-4-6")
max_tokens:  4096
temperature: 0
```

Temperature 0 is used for structured output to minimize non-determinism in the JSON response. The model is instructed to return a single JSON object with no markdown, no code fences, and no commentary.

### 6. Response parsing and validation

`validateAndNormalize()` checks:
- `verdict` is one of the three valid ReviewVerdict strings
- `summary` is a non-empty string
- Each issue has a valid `severity` value
- Invalid issues are silently dropped; `missingDocs` items are filtered to strings

`stripFence()` handles the case where the model wraps its response in a markdown code fence despite the instruction not to.

If parsing fails, the server action redirects to the submission detail page with `?review_error=1` so the UI can surface an error without creating a broken review record.

### 7. Missing document canonicalization

`canonicalizeMissingDocs(docs, profile.requiredDocuments)` normalizes each AI-emitted missing-document string back to the verbatim label from the review profile. Normalization uses exact string matching (case-insensitive, whitespace-collapsed) followed by a base-label match that strips parenthetical suffixes.

This step prevents the compare/delta engine from reporting false "resolved" or "newly missing" items caused by the model rephrasing the same document requirement across revision cycles.

### 8. Persistence

All write operations happen in a single SERIALIZABLE transaction (`persistReviewResultAndCompleteJob()` in `lib/reviews/persist-review.ts` — see [Review Job Queue and Worker](#review-job-queue-and-worker) for the transaction and retry details):
- One `Review` row is created with all snapshot fields populated and `rawPayload` set to the verbatim AI response
- `ReviewIssue` rows are created as nested `issues: { create: [...] }` within the Review create
- `submission.status` is updated in the same transaction (see step 9)
- The `ReviewJob` row is transitioned to `SUCCEEDED` in the same transaction

Snapshot fields capture the submission state at review time. If the user later edits their submission, prior review records remain accurate to what the AI actually evaluated.

`rawPayload` stores the raw AI JSON verbatim. It is not displayed in the UI but is available for debugging, auditing, and potential future replay without re-calling the API.

### 9. Status update

In the same transaction as review creation:

- If any ReviewIssue has `severity: "CRITICAL"`: `submission.status = "NEEDS_REVISION"`
- Otherwise: `submission.status = "REVIEWED"`

No intermediate status (such as a pending state) exists. The submission moves directly from its prior status to one of these two outcomes when the transaction commits.

### 10. Mock reviewer mode

Setting `MOCK_REVIEWER=true` in the environment causes `runReview()` to return a hardcoded `LIKELY_REJECT` result with two issues and two missing documents, bypassing the Anthropic API entirely. This is useful for local development and demo recordings where review latency or API cost matters.

## Review Job Queue and Worker

AI review execution is asynchronous. `requestReview()` does not call the Anthropic API or write a `Review` directly; it enqueues a `ReviewJob` row and returns. A separate long-running worker process claims and executes queued jobs.

### Request path

`requestReview()` (`lib/actions/review.ts`):
1. Confirms the caller is authenticated and owns the submission (`workspaceId` check).
2. Checks for an existing `QUEUED` or `RUNNING` job for the submission (`getActiveReviewJobStatus()`) and skips enqueueing if one is already active. This is what makes a repeated click or page refresh idempotent, not a database constraint on submission id.
3. Calls `enqueueReviewJob()`, which upserts on a unique `idempotencyKey` (`review:<submissionId>:<idempotencyToken>`), so a duplicate submit with the same token is also a no-op.
4. Redirects back to the submission detail page immediately. No review or job result is available yet at this point.

The submission detail page reads the most recent `ReviewJob` for the submission and, if it is `QUEUED` or `RUNNING`, mounts a client-side polling component (`ReviewJobStatusView`) that calls `getReviewJobStatus()` roughly every 3 seconds. `getReviewJobStatus()` returns only `id` and `status` — never `lastError`, `lockedBy`, `attempts`, or timestamps. On `SUCCEEDED` the component calls `router.refresh()` so the server re-renders with the new review; on `FAILED` or `DEAD_LETTER` it shows a generic failure message and refreshes so the Request Review button re-enables.

### Worker path

`npm run worker` runs `scripts/review-worker.ts`, which starts `runReviewWorker()` (`lib/jobs/review-worker.ts`) with a randomly generated `workerId` and listens for `SIGINT`/`SIGTERM` for graceful shutdown: stop claiming new jobs, let an in-flight job finish.

The worker loop:
1. Runs `recoverStaleReviewJobs()` on startup and again every 5 minutes.
2. Calls `claimNextReviewJob(workerId)`.
3. If a job was claimed, calls `processReviewJob(job)` and awaits it fully before looping again. The worker never processes more than one job at a time (concurrency is 1).
4. If nothing was queued, sleeps 5 seconds (interruptible on shutdown) and loops.

`processReviewJob()` (`lib/jobs/process-review-job.ts`) loads the submission and its artifacts, then runs the same review-profile-selection, prompt-building, and Claude-call pipeline described in [AI Review Pipeline](#ai-review-pipeline) above — just invoked from the worker instead of the request. On success it calls `persistReviewResultAndCompleteJob()`; on failure it classifies the error and calls `failReviewJob()`.

### Queue storage

The queue is a table in the same Postgres database as the rest of the app — there is no separate broker. The `ReviewJob` model maps to the `review_jobs` table (`@@map("review_jobs")` in `prisma/schema.prisma`).

### Claiming

`claimNextReviewJob()` runs a single raw SQL statement (a CTE plus `UPDATE ... RETURNING`) rather than a multi-statement interactive transaction, since a single round trip is safer under pgbouncer transaction pooling. It selects the oldest eligible row — `status = 'QUEUED'`, `availableAt <= NOW()`, `attempts < maxAttempts` — with `FOR UPDATE SKIP LOCKED` so concurrent workers cannot double-claim the same row, then in the same statement sets `status = 'RUNNING'`, increments `attempts`, and stamps `lockedAt`, `lockedBy` (the worker's id), and `startedAt`.

### Failure states

`failReviewJob()` classifies every failure as retryable or not:
- Retryable and `attempts < maxAttempts`: the job goes back to `QUEUED` with `availableAt` pushed into the future using exponential backoff (`30s * 2^(attempts-1)`, capped at 15 minutes), and `lastError` is recorded.
- Retryable but attempts exhausted: the job moves to `DEAD_LETTER`.
- Non-retryable (currently only "submission no longer exists"): the job moves to `FAILED` immediately, regardless of attempts remaining.

`maxAttempts` defaults to 3. `classifyError()` currently treats nearly every runtime failure (Anthropic API errors, timeouts, response parse/validation failures) as retryable — the bias is toward retrying anything ambiguous rather than guessing wrong and losing a review permanently. This is a bounded-retry queue, not a guaranteed-delivery or exactly-once one: a job that exhausts its attempts lands in `DEAD_LETTER` and stays there.

### Persistence

The Anthropic call happens outside any database transaction. Once `runReview()` returns, `persistReviewResultAndCompleteJob()` writes the `Review` row (with nested `ReviewIssue` rows), updates `submission.status`, and transitions the `ReviewJob` to `SUCCEEDED` — all in one `SERIALIZABLE` transaction (`lib/reviews/persist-review.ts`). The transaction computes `revisionNumber` as `COUNT(*) + 1` inside the transaction itself; under `SERIALIZABLE` isolation, Postgres aborts one of two concurrent transactions racing on the same `submissionId` (Prisma error `P2034`) rather than letting both compute the same revision number. On a `P2034` conflict the whole transaction is retried, up to 3 attempts.

The `ReviewJob → SUCCEEDED` transition inside that same transaction is ownership-guarded: it only applies `WHERE id = job.id AND status = 'RUNNING' AND lockedBy = job.lockedBy AND attempts = job.attempts`. If that guard matches zero rows — meaning this attempt's ownership was already superseded — the transaction throws and rolls back the entire write, including the `Review` and `Submission` update, rather than committing a review under a job it no longer owns.

### Stale recovery and ownership fencing

If a worker dies mid-job, its claimed `ReviewJob` would otherwise stay `RUNNING` forever. `recoverStaleReviewJobs()` finds `RUNNING` jobs whose `lockedAt` is older than a 45-minute threshold and requeues them (or dead-letters them if attempts are exhausted) through the same `failReviewJob()` path used for ordinary failures.

Because reclaiming a stale job is just another `failReviewJob()` call, and every completion or failure path is ownership-guarded on `id + lockedBy + attempts`, a worker whose job was reclaimed out from under it (e.g. it was slow, not actually dead) cannot later commit a review or fail the job on behalf of a newer attempt — its write matches zero rows and is a no-op.

### Runtime and deployment

- **Vercel** runs the Next.js web app: server components, server actions, and the polling read endpoint. It uses Supabase's transaction-pooled connection string, appropriate for many short-lived serverless invocations.
- **Supabase** hosts the Postgres database, including the `review_jobs` table. There is no separate queue infrastructure.
- **Railway** runs the review worker as a long-running Node process (`npm run worker`). It uses Supabase's session-pooled connection string, since a long-lived Prisma client benefits from a persistent session rather than per-query pooling.
- **Anthropic** is called directly from the Railway worker process, not from Vercel.

No Redis, message broker, or other external queue is involved. The queue is a Postgres table polled by a single worker process.

## Eval Harness

`lib/eval/` is a repeatable benchmark harness that runs the production
`selectProfile()` + `runReview()` pipeline directly (no DB writes, no
auth/workspace involvement) against a fixed set of 12 hand-authored,
human-reviewed synthetic cases in `evals/cases/`, covering all 9 review
profiles. Run via `npm run eval` (`scripts/run-eval.ts`); it measures verdict
accuracy, missing-doc precision/recall/F1, production-validation success
rate, four decomposed consistency/semantic signals, and (since the
evidence-grounding contract and persisted per-issue evidence described
above) evidence coverage, evidence-reference consistency, and a
grounding-validation-failure rate — see `evals/README.md` "Evidence
grounding metrics". It drove four rounds of prompt calibration on
`buildSystemPrompt()` (`v5` → `v8`), raising verdict accuracy from 56.7% to
76.7% on this benchmark. See `evals/README.md` for full metric definitions
and `evals/EXPERIMENTS.md` for the complete v5→v8 experiment history.

That frozen experiment history ends at `v8`. Production has since moved to
`v7r`: a reviewed reconstruction of the best-evidenced v7-lineage severity
calibration, not a byte-identical replay of the historical `v7` eval run.
`v7r` removes the `reviewChecks` field from the active output contract —
`reviewChecks` was v8's experimental endpoint and remains fully preserved in
git history and in `evals/EXPERIMENTS.md`, but it is not part of the current
production response. Current production behavior always reflects
`PROMPT_VERSION` in `lib/ai/reviewer.ts`, not the version named in the
frozen experiment table above. No further prompt-version experimentation is
planned.

## Compare and Delta Engine

`lib/ai/review-delta.ts` exports `computeDelta(latest, previous)` which takes two review snapshots (issues and missingDocs) and returns a `ReviewDelta`:

```typescript
type ReviewDelta = {
  resolved:     DeltaIssue[];  // in previous, not in latest
  persisted:    DeltaIssue[];  // in both
  introduced:   DeltaIssue[];  // in latest, not in previous
  docsResolved: string[];      // missing in previous, resolved in latest
  docsAdded:    string[];      // new in latest, not in previous
  hasChanges:   boolean;
};
```

**Issue matching** uses a two-tier approach to tolerate AI paraphrasing across revisions:

1. **Tier 1:** Same topic key (derived from category) plus a matching normalized code reference. Fires when both revisions cite the same code section for the same category.
2. **Tier 2:** Same topic key plus description token overlap. At least 4 of the first 10 significant tokens of one description must appear in the other, after stopword removal.

**Category families** (`CATEGORY_FAMILIES`) map related category phrasings to a shared key. For example, "Structural Documentation" and "Structural Calculations" both normalize to the `structural` family. This prevents the model's category wording variations from producing false churn.

**Document family matching** (`FAMILY_PATTERNS`) does the equivalent for missing-doc strings: "Site plan drawn to scale showing property lines" and "Dimensioned site plan" both map to the `site-plan` family. The longest (most specific) string in each family is used as the representative when building the delta output.

The compare page uses `computeDelta()` to determine which section (resolved, persisted, introduced) to place each issue in, and renders the results with color-coded severity badges.

## Engineering Decisions

- **Structured JSON output at temperature 0:** enables reliable parsing into typed issue rows and avoids unstructured prose that cannot be displayed in the UI.
- **Review profiles (8 permit-type-specific):** a single generic prompt produces lower-quality results; profiles give the model jurisdiction-appropriate focus areas, required-document lists, and reviewer guidance tailored to the permit type.
- **Snapshot fields on Review:** the full submission state is captured at review time so that reviews are immutable historical records; editing a submission after the fact does not corrupt prior reviews.
- **`rawPayload` on Review:** the verbatim AI JSON is stored for debugging and auditing without re-calling the API; also useful for future replay or analysis.
- **`canonicalizeMissingDocs`:** AI output is normalized against profile required-document labels to prevent false "resolved" deltas caused by the model rephrasing the same document requirement across revisions.
- **Two-tier issue matching:** code reference exact match first, then description token overlap; tolerates AI paraphrasing while keeping unrelated issues distinct.
- **Category families:** related category phrasings are mapped to shared keys to absorb model category drift across revisions without manual synonym tables.
- **Workspace-scoped queries:** every Prisma query filters by `workspaceId`, enforcing data isolation at the application layer; Supabase RLS can be added in a future version without schema changes.
- **Artifact metadata only:** the `storagePath` string and document label are stored, but no OCR or content extraction is performed; artifact metadata is already useful to the AI for document coverage reasoning.
- **Single-user workspace for MVP:** the `WorkspaceMember` join table is already in place; multi-user access requires only new rows and RLS policies.
- **Postgres-backed job queue, no separate broker:** `ReviewJob` is a regular table in the same database. This keeps review execution durable and retryable without adding Redis or another piece of infrastructure.
- **Ownership-guarded job transitions:** every job state change (fail, retry, dead-letter, complete) is scoped to `id + lockedBy + attempts`, not just job id, so a worker that has lost ownership of a job (e.g. after stale-job recovery reclaims it) cannot mutate a newer attempt's state.

## Limitations

- **No OCR or document content extraction.** Artifacts are attached as file metadata (name, type, size, label). The AI reviewer reasons about what documents are present based on labels, but cannot read the content of the files.
- **No jurisdiction code database.** Jurisdiction is a free-text field. The AI cites code sections from training knowledge; citations are best-effort and should be verified against current local requirements before use in a real permit submission.
- **Application-layer ownership only.** Supabase RLS is not enabled. The `workspaceId` filter in Prisma queries is the sole access control boundary.
- **Single-user workspace.** The current implementation assumes one user per workspace. The schema and bootstrap logic support adding team members, but no multi-user UI or invitation flow exists yet.
- **Bounded automatic retries, not guaranteed delivery.** A failed review attempt (Anthropic API error, timeout, or unparseable/invalid JSON) is retried automatically with backoff, up to `maxAttempts` (default 3), before the job lands in `DEAD_LETTER` and requires a manual new request. This is not an exactly-once queue.
- **Permit rules are not authoritative.** Counterparty is a review aid, not a regulatory source. Verdicts and issue flags reflect AI judgment and should be treated accordingly.

## See Also

- [README](../README.md)
- [Product Requirements](PRD.md)
- [Architecture (historical planning document)](ARCHITECTURE.md)
- [Demo Script](DEMO_SCRIPT.md)
