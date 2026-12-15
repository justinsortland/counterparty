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

Review Worker (Railway, `scripts/review-worker.ts`, long-running Node process)
  └── Polls the review_jobs table for QUEUED rows
        └── claimNextReviewJob() ──> processReviewJob()
              └── runReview() ──> Anthropic SDK ──> Claude API
                    └── persists Review + ReviewIssue + Submission status +
                        ReviewJob SUCCEEDED atomically in Postgres
```

Artifact files are referenced via a `storagePath` string field stored in Postgres. The application reads and writes file metadata through Prisma. For PDF artifacts, `lib/documents/extract-pdf.ts` extracts the document's text layer (via `pdfjs-dist`, page-by-page, chunked to ~800 characters per chunk) the first time a review runs against that artifact. If no text layer is found (`NO_TEXT_LAYER`), `lib/documents/extract-pdf-ocr.ts` rasterizes each page (`pdfjs-dist` + `@napi-rs/canvas`) and runs OCR (`tesseract.js`) on it as a fallback, up to a 150-page limit (`MAX_OCR_PAGES`); documents over that limit are rejected as unavailable rather than partially processed. Either path's result is cached on `ArtifactExtraction` (keyed by `artifactId`, with `extractionMethod` recording which path produced it, invalidated on parser/OCR-version change) so re-review doesn't re-extract. DOCX artifacts are also extracted: `lib/documents/extract-docx.ts` parses the document locally (`mammoth`, `extractionMethod: DOCX_TEXT`), rejects files over a 10 MB compressed-upload-size bound (`MAX_DOCX_SIZE_BYTES`) before download/parsing, and reuses PDF's `chunkPageText()` for deterministic chunking; the result is cached on the same `ArtifactExtraction` model. DOCX has no real page model, so its cached shape uses a single fixed placeholder page number purely for storage-shape compatibility with the PDF/OCR shape — it is never surfaced as page provenance (see "Source/evidence provenance" below). There is still no vision/image call anywhere in this codebase: image content that OCR cannot recover as text (e.g. photos) extracts nothing, and other non-PDF, non-DOCX file types (TXT, CSV, XLSX, legacy `.doc`) are not extracted at all.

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

Ownership enforcement is at the application layer. Every Prisma query that reads or writes application data includes a `where: { workspaceId }` filter. The `workspaceId` filter is the only boundary between users; the database adds no per-user rules. RLS is on for every table with no policies, and the Supabase data API roles have no access, so only Prisma can read or write application data; see [Database Access](SECURITY.md).

## User Flow

1. **Signup / login.** Supabase Auth handles credential creation and session issuance. On first login, `bootstrapWorkspace()` creates a `User`, a `Workspace`, and a `WorkspaceMember` row in a single transaction.

2. **Create a submission.** The user fills in title, address, jurisdiction, permit type, project type, scope of work, and optional reviewer context. A `Submission` row is created with `status: DRAFT`.

3. **Attach artifacts.** The user uploads plan documents, labeling each with a document type from a profile-specific list (e.g., "Dimensioned site plan showing property lines, setbacks, and both structures"). Each file is stored in Supabase Storage; file metadata is persisted as an `Artifact` row linked to the submission.

4. **Request an AI review.** The user clicks "Request Review" on the submission detail page. `requestReview()` checks that no job is already queued or running for the submission, then enqueues a `ReviewJob` row and returns immediately — it does not call the Claude API itself. The page shows a live "Queued" / "Reviewing…" status via client-side polling until the job finishes, then refreshes automatically.

5. **Worker processes the job.** A separate worker process (`scripts/review-worker.ts`, deployed on Railway) claims the queued job, reads the submission and its artifact list, selects a review profile, computes document coverage, builds a structured prompt, and calls the Claude API. See [Review Job Queue and Worker](#review-job-queue-and-worker) for the full mechanics.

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

resolvedJurisdictionId String?          (canonical JurisdictionId when set, e.g. "us-ca-los-angeles-county" — never an arbitrary string; see "Jurisdiction / AHJ Resolution" below)
resolutionStatus       ResolutionStatus @default(UNRESOLVED)
resolutionSource       String?          (a narrow closed union — "census" | "census+curated-mapping" | "user-confirmed" — never raw provider output)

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
reviewProfileId      String? (id of the ReviewProfile selected for this execution; null for reviews predating this field)
reviewProfileVersion String? (REVIEW_PROFILES_VERSION in force at execution time; null alongside reviewProfileId for historical reviews — see "Review Provenance" below)

rulePackId      String? (TEMPORARY STATE-only compatibility mirror — see "Jurisdiction rule grounding" below; the `rulePacks` relation is authoritative)
rulePackVersion String? (mirrors rulePackId's version; both null for a review with no applicable STATE pack, or predating this field)

rawPayload     Json          (verbatim AI response for auditability and debugging)

verdict        ReviewVerdict
summary        String
missingDocs    String[]

createdAt      DateTime      @default(now())
```

Reviews are immutable. Once created, they are never updated. The snapshot fields capture the full submission state at review time so that the compare page and report page always reflect what the AI actually saw, even if the submission is later edited.

### ReviewRulePack

```
id       String @id @default(cuid())
reviewId String

rulePackId      String  (RulePack.id at execution time — never re-derived from the current registry)
rulePackVersion String  (RulePack.version at execution time)
jurisdictionId  String? (canonical JurisdictionId, ONLY when truthfully selected via the trusted resolver — null for every STATE row, including all current production rows)
layer           RulePackLayer (STATE | LOCAL)
position        Int     (deterministic application order, 0-indexed)

@@unique([reviewId, rulePackId])
@@unique([reviewId, position])
```

One row per rule pack actually applied to a specific `Review` execution — the authoritative, order-preserving multi-pack provenance model. See "Jurisdiction rule grounding" below for the full selection/composition/persistence flow.

### ReviewIssue

```
id            String        @id @default(cuid())
reviewId      String
severity      IssueSeverity
category      String        (e.g. "Setbacks", "Egress", "Energy Compliance")
description   String
codeReference String?       (unverified model-generated text; may be null — see "Review Provenance" below)
evidence      Json @default("[]")  (resolved EvidenceItem[] snapshot backing this issue's cited evidence; empty for reviews predating this field)
remediationActionType String?  (one of five normalized values, or null — see "Structured issue remediation" below)
remediationAction     String?  (model-generated "what to do next" text; null together with the other two remediation columns for a genuinely null remediation or a historical pre-migration row)
remediationTarget     String?  (only ever validated/trusted for remediationActionType UPLOAD_DOCUMENT — see below)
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

ResolutionStatus   UNRESOLVED | RESOLVED | USER_CONFIRMED | AMBIGUOUS

ReviewJobStatus    QUEUED | RUNNING | SUCCEEDED | FAILED | DEAD_LETTER

PermitType         BUILDING | ELECTRICAL | PLUMBING | MECHANICAL | ZONING | GRADING

ProjectType        REMODEL | ADDITION | ADU | NEW_CONSTRUCTION | DECK_PATIO |
                   FENCE_WALL | POOL | DEMOLITION | OTHER

ReviewVerdict      LIKELY_APPROVE | CONDITIONAL | LIKELY_REJECT

IssueSeverity      CRITICAL | MAJOR | MINOR

RulePackLayer      STATE | LOCAL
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

## Review Provenance

Two distinct kinds of provenance exist on a `Review`/`ReviewIssue`, and neither should be confused with the other:

- **Execution provenance** (on `Review`): `modelVersion`, `promptVersion`, `reviewProfileId`, `reviewProfileVersion`. Identifies HOW a review was produced.
- **Source/evidence provenance** (on `ReviewIssue.evidence`): identifies WHAT structured information Counterparty actually supplied or resolved in support of one specific finding.

### Execution provenance

`modelVersion` (`REVIEW_MODEL`) and `promptVersion` (`PROMPT_VERSION`) record the model and prompt contract used. `reviewProfileId` and `reviewProfileVersion` record the `id` of the `ReviewProfile` (`lib/ai/review-profiles.ts`) actually selected and used to build that call's `ReviewInput`, plus the shared `REVIEW_PROFILES_VERSION` in force at that moment. All four are threaded through from the values actually used for that execution — the caller's own `selectProfile()` result (`lib/jobs/process-review-job.ts`) is passed to `persistReviewResultAndCompleteJob()`/`persistReviewResult()` (`lib/reviews/persist-review.ts`) — never re-derived from the submission's current `permitType`/`projectType` at persistence time, so editing a submission later cannot retroactively change what a past review says it used.

`REVIEW_PROFILES_VERSION` (`lib/ai/review-profiles.ts`) is currently `"v1"` — one value shared by every profile in the `PROFILES` registry, not a per-profile version. All profiles are authored and maintained as a single literal object edited together, with no independent per-profile revision history in the codebase today; the constant is bumped whenever any profile's `reviewerGuidance`, `requiredDocuments`, or `focusAreas` changes in a way that could materially change review output.

Reviews created before `reviewProfileId`/`reviewProfileVersion` existed have both fields `null`. No backfill was attempted — there is no reliable way to know after the fact which profile definition produced an old review. The UI does not guess: `formatReviewProfileLabel()` (`lib/reviews/format-review-provenance.ts`) renders `"Not recorded"` whenever either field is null.

Recording this configuration identifies what produced a review. It does not make that review's output reproducible: calling the Anthropic API again with the identical recorded model, prompt version, and profile is not guaranteed to return the same JSON. Execution provenance is an identity record, not a replay mechanism.

**`PROMPT_VERSION` convention.** Per the convention documented in `lib/ai/reviewer.ts`, `PROMPT_VERSION` must change whenever any of the following changes: the prompt wording itself (`buildSystemPrompt()`/`buildUserMessage()`), the structured reviewer output contract (the JSON schema the model is instructed to return, or how `validateAndNormalize()` parses/validates it), or evidence-catalog semantics/representation supplied to the model (`buildEvidenceCatalog()`'s item types/IDs/ordering, or how `formatEvidenceCatalog()` presents them). A change to any of these three can change what the model is asked to do or how its output should be interpreted, so reviews from different prompt versions are not directly comparable. This is also why the schema does not carry separate `reviewerVersion` or `evidenceCatalogVersion` fields — a deliberate scoping decision, not an oversight: `PROMPT_VERSION` already covers all three concerns as one value. `PROMPT_VERSION` is unaffected by profile-content changes, which are tracked separately via `REVIEW_PROFILES_VERSION`.

### Source/evidence provenance

`ReviewIssue.evidence` stores the resolved `EvidenceItem[]` snapshot backing that issue's model-cited `evidenceRefs`, resolved against the same in-memory evidence catalog `runReview()` built and validated for that call (`buildEvidenceCatalog()`/`validateAndNormalize()` in `lib/ai/reviewer.ts` — every issue must cite at least one valid catalog id or the whole review fails). Evidence types (`EvidenceItem.type` in `lib/ai/reviewer.ts`): `SCOPE_FACT`, `ARTIFACT`, `DOCUMENT_REQUIREMENT`, `DOCUMENT_EXCERPT`, and `JURISDICTION_RULE`. This is the one form of provenance in the system that is traceable to something Counterparty actually supplied or computed — it is not model-invented text.

`DOCUMENT_EXCERPT` items carry the server-extracted text described in "System Overview" above (`lib/documents/extract-pdf.ts`, `lib/documents/extract-pdf-ocr.ts`, `lib/documents/extract-docx.ts`, all cached on `ArtifactExtraction`) — never re-derived or re-fetched at review time. `buildDocumentExcerptItems()` (`lib/ai/reviewer.ts`) deterministically selects whole chunks in `(artifact, page, chunk)` order under a fixed 12,000-character total budget per review call, stopping entirely at the first chunk that would exceed the remaining budget (no truncated/partial excerpts, no reordering to fit a smaller later chunk).

Excerpt id and label format differs by source type, since PDF/OCR and DOCX have different page semantics:
- **PDF/OCR** (page-addressable): id `excerpt:<artifactId>:p<pageNumber>:c<chunkIndex>` (1-based page, 0-based chunk index), label `<label> · Page <pageNumber>` — a genuine page number.
- **DOCX** (chunk-only, no real page numbers): id `excerpt:<artifactId>:c<chunkIndex>` — no page segment — label `<label> · Excerpt <chunkIndex + 1>` (1-based for display). DOCX's internal placeholder page number (see "System Overview" above) is never read when building this id/label, so it can never leak into the UI as if it were a real page.

`PROMPT_VERSION` was bumped to `v7r-evidence-docx` when DOCX excerpts were wired into the evidence catalog — no new `EvidenceItem.type` was added; DOCX reuses `DOCUMENT_EXCERPT`. The persisted `ReviewIssue.evidence` snapshot for a `DOCUMENT_EXCERPT` item is the exact server-built excerpt text at review time, not a value re-derived later from the current `ArtifactExtraction` row.

`codeReference`, by contrast, remains free-form model-generated text (e.g. `"CBC Section 1030.2"`). It is not validated against a legal or code database, a web lookup, or jurisdiction source material — the model is only instructed to cite codes it is "confident" about and use `null` otherwise. On both the submission detail page and the printable report page, `codeReference` is rendered in its own block labeled "Suggested code reference · Unverified" (`formatCodeReferenceLabel()` in `lib/reviews/format-code-reference.ts`), visually and structurally separate from the grounded "Evidence" disclosure (`formatEvidenceForDisplay()` in `lib/reviews/format-evidence.ts`). Counterparty does not verify the cited section, and the UI is written not to imply otherwise.

On the submission detail page, a `DOCUMENT_EXCERPT` evidence entry renders its source/page label (e.g. "Site plan · Page 3") followed by the excerpt text itself in a quote-style block (`<blockquote>`, indented with a left border) visually distinct from the issue's own `description` prose — since this is verified, server-supplied text (not a model claim), it deliberately does NOT carry the "Unverified" styling `codeReference` uses. The printable report page (`app/(dashboard)/submissions/[id]/report/page.tsx`) renders the same Evidence disclosure through the SAME shared formatter (`formatEvidenceForDisplay()`), always expanded (no `<details>`/click-to-reveal, since a printed page can't include the result of a click a reader never made).

#### Jurisdiction rule grounding (`JURISDICTION_RULE`)

`lib/rules/` is a checked-in, versioned, server-only rule-pack foundation — pure data plus deterministic selector/gate functions, no DB model, no live retrieval, no embeddings. `RulePack`/`JurisdictionRule` (`lib/rules/types.ts`) carry `ruleStatement`, `applicability`, `caveats`, `legalEffect`, `reviewerGuidance`, `sourceUrl`/`sourceName`, and a `reviewStatus` of `PROVISIONAL` or `HUMAN_REVIEWED`. `getReviewedRules()` (`lib/rules/reviewed-rules.ts`) is the ONLY gate a rule ever passes through to reach the model — a `PROVISIONAL` rule is correctly excluded from every catalog, model call, and eval, with no override. `selectRulePack(jurisdiction, reviewProfileId)` (`lib/rules/select-pack.ts`) is conservative by design: `isCaliforniaJurisdiction()` (`lib/rules/jurisdiction.ts`) only matches a clearly-formatted California jurisdiction string, and an unsupported/ambiguous jurisdiction or profile resolves to `null` — never a guessed match. `validateRulePack()` (`lib/rules/validate-pack.ts`) fails fast at import time on a malformed rule, including a `sourceUrl` outside the allowed HTTPS official-domain allowlist (`lib/rules/source-url.ts`).

The current pilot content is California state ADU law only, scoped to the `building-adu` review profile: pack `california-building-adu` v1, two `HUMAN_REVIEWED` rules — `rule:california:building-adu:setback` (`legalEffect: AGENCY_LIMIT` — a 4-ft side/rear setback ceiling a local agency may not exceed) and `rule:california:building-adu:height` (`legalEffect: APPLICANT_ENTITLEMENT` — a height floor, 16 ft detached / 25-ft-or-lower attached, the agency must allow). `legalEffect` and `reviewerGuidance` exist specifically because a state ceiling/floor rule is not, by itself, evidence that a project is deficient: `buildSystemPrompt()`'s per-`legalEffect` instructions (`AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT`/`PROJECT_REQUIREMENT`/`PROCEDURAL_PROTECTION`) tell the model when a rule may support a finding at all — e.g. an `AGENCY_LIMIT` rule may only ground a finding when the submission itself establishes a stated local requirement stricter than the state ceiling, never merely because the rule exists.

`buildJurisdictionRuleItems()` (`lib/ai/reviewer.ts`) maps each reviewed rule onto a `JURISDICTION_RULE` `EvidenceItem`: `label` carries the rule's title/section, `value` carries the full curated rule text (legal effect, rule statement, applicability, caveats, reviewer guidance) for the MODEL's use, and `sourceUrl`/`sourceName` are carried on their own typed fields, populated exclusively from the checked-in rule — the model is never shown, and never returns or reconstructs, a URL. A `JURISDICTION_RULE` id goes through the exact same evidence-grounding contract every other evidence type already uses: `validateEvidenceRefs()` rejects an invented rule id the same as any other hallucinated evidence ref, failing the whole review rather than silently dropping one issue. No `EvidenceItem` fields were added for pack-level provenance (no `rulePackId`/`rulePackVersion`/`jurisdictionId` on the evidence item itself) — pack provenance lives one level up, on the `Review`, described next.

**Multi-pack composition and per-review provenance.** `lib/jobs/process-review-job.ts` computes an ordered `AppliedRulePack[]` ONCE per review execution via `selectRulePacks(context)` (`lib/rules/select-pack.ts`) — the runtime source of truth for "which packs apply," superseding the older single-pack `selectRulePack()` (kept only as a narrow, still-tested compatibility wrapper that `selectRulePacks()`'s `STATE` branch delegates to verbatim, so every pre-existing `(jurisdiction, reviewProfileId)` applicability result is unchanged). The current two-layer contract supports zero-or-one `STATE` pack at `position: 0` and zero-or-one `LOCAL` pack at `position: 1`: the `STATE` branch is unchanged free-text `isCaliforniaJurisdiction()` matching and never populates `jurisdictionId`; the `LOCAL` branch requires `resolutionStatus === "USER_CONFIRMED"` plus a canonical `resolvedJurisdictionId` (`lib/geo/`, see "Jurisdiction / AHJ Resolution" below) matching a `HUMAN_REVIEWED` `LOCAL` pack in the registry — never a raw address or the free-text `jurisdiction` field. `composeReviewedRules()` (`lib/rules/reviewed-rules.ts`) then concatenates each applied pack's own `getReviewedRules()` output in `position` order: no topic-based merging, no "local overrides state" precedence logic, and a hard `RulePackCompositionError` on a duplicate applied-pack id/position or a duplicate rule id across packs (rule ids are also enforced globally unique across the whole registry by `validateRulePackRegistry()`, not just within one pack). The SAME `AppliedRulePack[]` value drives both the `jurisdictionRules` threaded into that call's `ReviewInput` (consumed by `buildJurisdictionRuleItems()` above) and the persisted provenance below — never independently recomputed after the model responds.

`Review.rulePacks` (the `ReviewRulePack` relation, see "Data Model" above) is the authoritative, order-preserving provenance record: one row per applied pack, written atomically alongside the `Review`/`ReviewIssue` rows in the SAME nested `tx.review.create({ data: { rulePacks: { create: ... } } } )` call (`lib/reviews/persist-review.ts`'s `deriveRulePackProvenance()`/`persistReviewCore()`) — never a separate best-effort write. `Review.rulePackId`/`rulePackVersion` (nullable columns) are now a TEMPORARY, `STATE`-only compatibility mirror derived from the same `AppliedRulePack[]` during this migration — both remain dual-written for now, alongside the authoritative `rulePacks` rows, with no removal date promised and no new reader ever preferring them over `rulePacks`. `jurisdictionId` on a `ReviewRulePack` row is null for every `STATE` entry (that path never consults the trusted resolver) and populated only where a `LOCAL` pack was truthfully selected via `resolvedJurisdictionId`/`resolutionStatus`. A historical Review with a fully-populated legacy `rulePackId`/`rulePackVersion` pair was additively backfilled with one equivalent `STATE`/position-0/`jurisdictionId: null` `ReviewRulePack` row (no destructive migration); a Review with an incomplete/null legacy pair got zero backfilled rows.

The eval harness's fallback rule-selection path — `buildJurisdictionRuleItems()`'s `defaultJurisdictionRules()`, used only when a caller's `ReviewInput` doesn't carry a precomputed `jurisdictionRules` list (i.e. `lib/eval/runner.ts`'s `runCase()`, which calls `runReview()` directly) — now calls the SAME `selectRulePacks()`/`composeReviewedRules()` pair the runtime worker path uses, closing a gap where eval never exercised multi-pack composition. `BenchmarkCase` (`lib/eval/types.ts`) gained optional `resolvedJurisdictionId`/`resolutionStatus` fields, threaded through by `runCase()` onto the `ReviewInput`'s own same-named optional fields and defaulting to `null`/`"UNRESOLVED"` (no LOCAL-pack eligibility fabricated from raw case address/jurisdiction text — same trust boundary as runtime). Since the real `RULE_PACKS` registry still contains zero `LOCAL` packs, these fields cannot themselves cause a `LOCAL` pack to apply in a real eval run today; `STATE`+`LOCAL` composition, the `USER_CONFIRMED` gate, a mismatched canonical id, and a `PROVISIONAL` `LOCAL` pack are all proven deterministically instead, using the existing synthetic `FIXTURE_LOCAL_RULE_PACK` fixture injected only inside tests (`lib/ai/__tests__/reviewer.test.ts`, `lib/rules/__tests__/select-pack.test.ts`) — never reachable from a real `ReviewInput`.

**"Rule packs" provenance display.** The submission detail page and the printable report each show a single compact "Rule packs" line (e.g. "Rule packs: California Building ADU v1"), styled like the existing Model/Prompt/Profile metadata line. `formatRulePacksLabel()`/`formatRulePackEntryLabel()` (`lib/reviews/format-review-provenance.ts`) read ONLY that specific Review's own `rulePacks` (queried `orderBy: { position: "asc" }` — never relying on relation insertion order, and never the legacy singular mirror or the current Submission's jurisdiction/resolution state), so a Review's displayed provenance never changes after the fact even if the submission's address/AHJ is later re-resolved. `RulePack` gained a server-controlled `displayName` field (`lib/rules/types.ts`, e.g. "California Building ADU") specifically for this label; a `ReviewRulePack` row whose `rulePackId`/`rulePackVersion` no longer matches anything in the CURRENT registry (a pack retired or re-versioned since that review ran) falls back to a plain "Rule pack `<id>` `<version>`" string — clearly provenance, never a reconstructed or invented legal name. A Review with zero applied packs omits the line entirely (no fabricated "None" value). Raw `STATE`/`LOCAL` layer labels, precedence/conflict badges, and "local overrides state" language are all deliberately omitted — position order alone conveys display order, and no real local pack exists yet to make legal-conflict UI meaningful.

`PROMPT_VERSION` was bumped to `v8-jurisdiction-rules` when `JURISDICTION_RULE` evidence was originally wired into the catalog and prompt, and has NOT changed for the multi-pack composition/provenance milestone described above — no prompt wording, output schema, or evidence-catalog representation change was made; the reviewer receives the identical composed rule list it always did, just computed by a different (multi-pack-capable) selector.

On both the submission detail page and the printable report, a cited rule renders as "Official source" — deliberately never "Verified source," since Counterparty does not verify AHJ interpretation or legal compliance. The rendered link comes ONLY from the persisted `EvidenceItem.sourceUrl`, and only after `formatEvidenceForDisplay()` (`lib/reviews/format-evidence.ts`) independently checks it is a non-empty, `https:`-parseable URL — a second, simpler read-time check than the rule-pack's own write-time domain allowlist, so the UI never blindly trusts whatever ended up in a persisted evidence snapshot (including a historical/corrupt row). A missing or invalid `sourceUrl` degrades to text-only, never a crash and never an invented link. `codeReference` remains free-form, unverified model text rendered separately as "Suggested code reference · Unverified" (unchanged from before this milestone) — the two never cross-contaminate even when the same issue carries both. A one-sentence disclaimer ("Sources are provided for review context; the applicable authority having jurisdiction remains authoritative.") appears in the existing footer area on both surfaces, gated on whether the review actually cites a rule (`hasJurisdictionRuleEvidence()`) — deliberately not a modal, legal page, or acceptance flow.

Eval support otherwise reuses the existing evidence-label precision/recall/F1 infrastructure (`computeEvidenceLabelGrounding()`, `lib/eval/metrics.ts`) unmodified: every evidence id — including a `rule:<jurisdiction>:<profile>:<slug>` id — was already treated as an opaque string throughout `lib/eval`, so no second eval framework was needed. As of this milestone, zero eval fixtures carry an expected `HUMAN_REVIEWED` rule label: the existing 12 cases don't state facts either pilot rule's conditional applicability actually depends on (a stated conflicting local requirement, for the setback rule), so adding one would have been a fabricated expectation rather than a genuine one.

**Pilot scope as of this milestone's close — California state ADU law only** (`building-adu` profile, 2 rules), now wrapped in a general STATE+LOCAL multi-pack composition/provenance foundation with zero real `LOCAL` packs. Evidence precision/recall against human-labeled ground truth for `DOCUMENT_EXCERPT`/other evidence types also remains unmeasured pending human-reviewed expected-evidence labels — see `evals/README.md` "Evidence-label grounding (human-reviewed)". Not yet built at this milestone's close, and explicitly out of scope here: a first real city/county `LOCAL` rule pack, migrating `STATE` applicability off the free-text jurisdiction string onto trusted canonical AHJ identity, semantic legal conflict/preemption modeling between `STATE` and `LOCAL` rules, additional states/jurisdictions, broader code coverage beyond these two rules, automatic legal-source updating, an eventual decision on removing the legacy singular-field mirror, and rule curation/admin tooling. (Address → AHJ resolution has since shipped as its own bounded pilot — see "Jurisdiction / AHJ Resolution" below — but it does not select or change rule-pack content; resolving Los Angeles County as the AHJ does not enable any local rule checking here. The first real `LOCAL` rule pack anticipated here has SINCE shipped — see "Los Angeles County LOCAL Rule Pack" below; the current production registry now contains one STATE pack and one LOCAL pack, not zero.)

#### Structured issue remediation

Each `ReviewIssue` may carry an optional `IssueRemediation` — one concrete "what should the applicant/reviewer do next about THIS issue" instruction, shipped across three commits (`e2842ea` "Add structured issue remediation", `bfa2b03` "Validate remediation targets against missing documents", `b0f5a83` "Add remediation eval metrics") plus this commit's UI/report rendering. `actionType` is a small, strictly typed taxonomy of five values — `UPLOAD_DOCUMENT`, `REVISE_DOCUMENT`, `PROVIDE_INFORMATION`, `RESOLVE_WITH_AHJ`, `NO_ACTION` — persisted as three nullable `String` columns (`remediationActionType`/`remediationAction`/`remediationTarget`; deliberately not a Prisma enum, for forward-compatibility of a still-young taxonomy, not weaker validation). `validateRemediation()` (`lib/ai/reviewer.ts`) validates the model's raw `remediation` field: a structurally invalid object (unknown `actionType`, missing/blank `action`) degrades to `null` rather than failing the whole review — the same coercion pattern this file already applies to `category`/`codeReference`. Remediation inherits the parent issue's own evidence; there is no separate remediation-specific evidence snapshot.

`UPLOAD_DOCUMENT.target` is hard-validated against `computeCoverage(profile.requiredDocuments, artifacts).uncovered` — the exact set of documents currently missing for that submission, the same deterministic computation already used elsewhere in the reviewer/prompt/UI. A target that does not exactly match a currently-missing document (invented, a near-match, or already satisfied) is cleared to `undefined` while `actionType`/`action` are preserved — a coercion of one field, never a review-failing throw. No equivalent hard check exists for the other four action types' `target` today.

`buildSystemPrompt()` carries `legalEffect`-aware remediation guidance: for an issue grounded in an `AGENCY_LIMIT` or `APPLICANT_ENTITLEMENT` jurisdiction rule, the model is instructed to prefer `RESOLVE_WITH_AHJ` over telling the applicant to revise their design to satisfy a stricter local requirement or give up a protected entitlement, when the facts support it. This is prompt guidance only — there is no deterministic post-hoc coercion anywhere in the pipeline that rewrites a model-chosen `actionType`.

**Eval instrumentation (diagnostic only, `lib/eval/metrics.ts`, unmodified in this commit).** Remediation coverage (share of issues with non-null remediation), an action-type distribution, missing-document remediation alignment (whether an `UPLOAD_DOCUMENT` issue's `target` matches an actual missing document), and the jurisdiction remediation inversion rate — the rate at which an `AGENCY_LIMIT`/`APPLICANT_ENTITLEMENT`-grounded issue's remediation is `REVISE_DOCUMENT` (a likely inversion of the rule's actual legal effect) rather than `RESOLVE_WITH_AHJ`. None of these gate CI, block a review, or coerce model output — they are observational signals surfaced in the eval Markdown/JSON output only.

**Rendering.** On both the submission detail page and the printable report, a non-null remediation renders under a shared "What to do next" heading (`lib/reviews/format-remediation.ts`'s `REMEDIATION_HEADING`/`formatRemediationForDisplay()`, layered on top of the existing `parseRemediation()` read-side reconstruction from `e2842ea` — malformed/partial persisted rows, and any `actionType` outside the current taxonomy, reconstruct to `null` rather than being rendered as trusted content). `formatRemediationForDisplay()` maps `actionType` to a small, restrained user-facing label (e.g. "Upload document", "Confirm with AHJ", "Informational") — the raw enum value is never rendered anywhere. `target` is surfaced ("Required document: …") ONLY for `UPLOAD_DOCUMENT` — the one `actionType` whose target is server-validated — and only when it is not already redundant with the `action` text (a simple case-insensitive substring check, not NLP). Both surfaces render remediation in a distinct, always-fully-visible blue-tinted callout (no `<details>`/click-to-reveal on the report, matching the existing `ReportIssueEvidence` precedent — a printed page can't include the result of a click a reader never made), placed between the issue's `description` and its `codeReference`/Evidence so it cannot be mistaken for either. A historical row with all three remediation columns null renders no remediation block at all, identical to a genuinely `null` remediation.

No `PROMPT_VERSION` bump was needed for this commit — it is UI/report/tests/docs only; `PROMPT_VERSION` remains `v9-remediation`, last bumped in `e2842ea` when the remediation field was added to the model-facing output contract.

**One real DEV sanity run.** One synthetic California `building-adu` submission — explicitly labeled synthetic test data in both `scopeOfWork` and `reviewContext` — was built to exercise both remediation classes in a single Anthropic call: it omitted exactly one canonical required document ("Electrical single-line diagram") and stated a fictional Springfield, CA local plan-review requirement of a 6-ft side/rear setback, conflicting with the real state 4-ft ceiling (`rule:california:building-adu:setback`, `legalEffect: AGENCY_LIMIT`). The one real call produced: a missing-document issue with `actionType: UPLOAD_DOCUMENT` and `target` exactly matching the omitted document, and a jurisdiction issue citing the setback rule with `actionType: RESOLVE_WITH_AHJ` (not a design-revision instruction). Running the Commit 2 jurisdiction-inversion metric against this result scored it clean: 1 scoreable issue, 0 inversions, 100% `RESOLVE_WITH_AHJ`. This is plumbing/behavior validation from a single stochastic run — evidence about current behavior, not a benchmark or a reliability guarantee, and not something a future run is guaranteed to reproduce.

**Broader legal-language calibration remains an open follow-up.** This milestone addressed the next-action contract specifically; some issue-description wording observed across this and prior sanity runs still uses categorical legal phrasing at times (e.g. language implying a requirement "cannot be enforced" or the agency "must" act) — out of scope here, flagged for a future prompt-calibration pass, not silently patched as part of this commit.

**Not implemented / explicitly future work:** task assignment or an applicant-response/"mark resolved" workflow, deterministic profile-authored submission guidance beyond the model's own remediation text, broader legal-language/severity calibration (see above), and additional rule packs beyond the existing California ADU pilot. (Address → AHJ resolution has since shipped separately — see "Jurisdiction / AHJ Resolution" below.)

### Review details UI

The submission detail page shows a small "Review details" line under each review's issue list: `Model`, `Prompt`, `Profile`, `Rule packs` (omitted when the review applied zero packs), `Generated`. `Profile` reads `"Not recorded"` for historical reviews with null provenance, per `formatReviewProfileLabel()` above; `Rule packs` reads the review's own `ReviewRulePack` provenance via `formatRulePacksLabel()` — see "Jurisdiction rule grounding" above.

## Jurisdiction / AHJ Resolution

A bounded pilot (`a0ee1ea`, `9a96c1c`, `c971aa3`, and this commit) resolves a submission's address to a canonical `JurisdictionId` — the local permitting authority (AHJ, authority-having-jurisdiction) — as a concept DISTINCT from `lib/rules/`'s rule-pack applicability (`isCaliforniaJurisdiction()`/`selectRulePack()`, which reads the free-text `jurisdiction` field and is untouched by this pilot) and DISTINCT from the free-text `jurisdiction` field itself, which remains user-entered, unverified metadata.

**Census establishes geography, not permitting authority.** `lib/geo/census-provider.ts` calls the US Census Geocoder (`geocoding.geo.census.gov`, no API key) and parses its response into a small provider-independent `ResolvedGeography` shape (state/county/incorporated-place/CDP names and FIPS codes). Census identifies WHERE an address is, geographically — it has no concept of which government office issues building permits there. Mapping geography to an actual permitting authority is a separate, human-reviewed step (below).

**FIPS identifiers are load-bearing; names are diagnostic-only.** Every match — state identity (`lib/geo/state.ts`) and local AHJ mapping (`lib/geo/resolve-mapped-jurisdiction.ts`) — matches on Census FIPS *component* codes (e.g. county `"037"`, never the 5-digit GEOID `"06037"`) taken verbatim from the provider response, never on the accompanying `*Name` fields or any raw address/postal-city string. A provider response missing a required name+FIPS pair is treated as a parse `ERROR`, never a partial/guessed geography.

**`HUMAN_REVIEWED` AHJ mappings.** `lib/geo/mappings.ts` is a checked-in, versioned registry of `AhjMapping` records (mirroring `lib/rules/`'s `RulePack`/`RuleReviewStatus` convention) — only a `HUMAN_REVIEWED` mapping can ever produce a trusted resolution. Today the registry has two entries, both resolving to `us-ca-los-angeles-county` for confirmed unincorporated LA County territory: unincorporated Marina del Rey (LA County FIPS `"037"`, Marina del Rey CDP FIPS `"45806"`, confirmed absence of an incorporated-place FIPS), sourced to LA County Public Works' official permits page; and unincorporated East Los Angeles (LA County FIPS `"037"`, East Los Angeles CDP FIPS `"20802"`, confirmed absence of an incorporated-place FIPS), sourced to the LA County DPW East Los Angeles Building and Safety field office. This is curated coverage of these two specific confirmed CDPs only — not complete unincorporated LA County coverage; an address in any other unincorporated LA County CDP still resolves to state-level `us-ca` (no local candidate), never a guess. Zero or one matching `HUMAN_REVIEWED` mapping is the expected/only-tested-in-production case; more than one matching mapping resolves to `AMBIGUOUS` rather than guessing.

**Canonical IDs identify authorities, not postal communities.** `us-ca-los-angeles-county` means "Los Angeles County is the permitting authority," not "this address is in a place called Los Angeles County" — the distinction matters because Marina del Rey (a postal/CDP name) is unincorporated LA County territory with no separate local government of its own; the canonical id reflects the actual authority, not the mailing-address community name.

**Lifecycle persistence.** `Submission.resolvedJurisdictionId` (a `JurisdictionId` or `null`), `resolutionStatus` (`ResolutionStatus`: `UNRESOLVED` (default) | `RESOLVED` | `USER_CONFIRMED` | `AMBIGUOUS`), and `resolutionSource` (a narrow closed string union — `"census"` | `"census+curated-mapping"` | `"user-confirmed"` — `lib/geo/resolution.ts`) are additive, nullable columns added ahead of this pilot's wiring; a submission that predates resolution entirely, or one Census could never resolve, simply stays at the `UNRESOLVED` default — never a crash, never a guessed authority.

**External resolution is best-effort, after the primary save.** `lib/submissions/create-submission.ts`/`update-submission.ts` call `applySubmissionJurisdictionResolution()` (`lib/submissions/apply-jurisdiction-resolution.ts`) only AFTER the submission's `db.submission.create`/`update` has already committed — a Census outage, timeout, or malformed response degrades to `{ status: "ERROR" }` (never a thrown exception) and simply leaves the submission `UNRESOLVED`; it can never block or fail a submission save.

**Address-change invalidation + stale-write protection.** Editing a submission's address resets `resolvedJurisdictionId`/`resolutionStatus`/`resolutionSource` to `null`/`UNRESOLVED`/`null` in the SAME `db.submission.update` call that saves the new address (`resolutionInvalidationForAddressChange()`) — an old (possibly `USER_CONFIRMED`) resolution can never survive onto a new address. The subsequent re-resolution write is guarded: `db.submission.updateMany({ where: { id, address }, ... })`, where `address` is the exact value that was resolved — if a newer edit has since changed the address, zero rows match and the stale result is silently discarded rather than overwriting the newer state. No versioning column, no locking.

**User confirmation policy for local AHJs.** A `RESOLVED` local candidate (currently only `us-ca-los-angeles-county`) is a suggestion, not a confirmed fact, until a user explicitly confirms it (`lib/submissions/confirm-jurisdiction.ts`, invoked via `lib/actions/jurisdiction.ts`'s `confirmJurisdiction()` server action). The client submits only the submission id — never a trusted `JurisdictionId` to write. The action: (1) scopes the read to `{ id, workspaceId }`, so a cross-workspace submission id is indistinguishable from a nonexistent one; (2) requires `resolutionStatus === "RESOLVED"` AND `resolvedJurisdictionId` to be `isConfirmableLocalJurisdiction()` — present as a `jurisdictionId` in the checked-in `AHJ_MAPPINGS` registry, deliberately not a generic "contains county" string heuristic, so a future local id becomes confirmable simply by adding a registry entry, and a state-level identity like `us-ca` (never in that registry) can never be confirmed through this action; (3) writes `resolutionStatus: "USER_CONFIRMED"`, `resolutionSource: "user-confirmed"` via a guarded `updateMany({ where: { id, workspaceId, address, resolvedJurisdictionId, resolutionStatus: "RESOLVED" }, ... })` — mirroring Commit 2's stale-write pattern — so a stale confirmation attempt against a submission whose address/candidate has since changed writes zero rows rather than overwriting newer state. `resolvedJurisdictionId` itself is never written by this action, only read and re-asserted as an unchanged guard condition. No Census call occurs during confirmation.

**Display never exposes internal identifiers.** `lib/submissions/jurisdiction-display.ts`'s `formatJurisdictionDisplay()` maps `(resolvedJurisdictionId, resolutionStatus)` to one of six safe display states (`UNRESOLVED`, `STATE_RESOLVED`, `LOCAL_SUGGESTED`, `LOCAL_CONFIRMED`, `AMBIGUOUS`, `UNKNOWN`) and resolves a local display name from the mapping's own `AhjMapping.displayName` (never a raw Census place-name string, never the raw `JurisdictionId`); an id absent from both the state registry and `AHJ_MAPPINGS` degrades to `UNKNOWN` rather than being shown as a trusted authority. `formatResolutionSourceLabel()` maps the raw `resolutionSource` union to a friendly sentence ("Resolved from U.S. Census geography" / "Matched to a reviewed Counterparty AHJ mapping" / "Confirmed by user") and returns `null` — never the raw string — for anything unrecognized. On the submission detail page, this renders as a compact block in the existing "Details" section: a suggested-but-unconfirmed local candidate shows a "Confirm authority" action and a "Not correct? Edit the project address or leave this authority unconfirmed" note (no manual AHJ picker exists yet); a confirmed or suggested local candidate additionally shows a restrained "Jurisdiction resolution identifies the permitting authority; local rule coverage may vary" note — Los Angeles County resolving as the AHJ does NOT mean any LA County rule pack exists or was applied to the review (it doesn't — see "Jurisdiction rule grounding" above, which remains California-state-only).

**No raw Census payload or coordinates persisted.** `resolveGeographyFromAddress()` never logs the address, the request URL (which embeds the address), or the raw JSON response, and only the small derived `ResolvedGeography` shape (names + FIPS) is ever used further in-process — it is not persisted to the database at all; only the final canonical `resolvedJurisdictionId`/`resolutionStatus`/`resolutionSource` are stored on `Submission`. The same Census match's `coordinates` field is additionally parsed into a small transient `{ latitude, longitude }` shape (fails closed to `undefined` for a missing/malformed/out-of-range value) — used ONLY as in-process input to the Coastal Zone GIS screening described below, never logged, and never persisted anywhere.

**Worker/reviewer do not call Census.** `git diff --stat` across this commit and the two prior ones in this milestone confirms zero new Census dependency in `lib/jobs/`, `lib/ai/reviewer.ts`, `lib/eval/`, or the report page — Census participates only in the submission create/edit/confirm lifecycle described above.

**Privacy.** The user-entered project address is sent to the US Census Geocoder to resolve geography; a small transparency note appears near the address field on the create/edit form. Counterparty does not persist the raw Census response or any coordinates — only the derived canonical resolution fields on `Submission`.

**Census attribution.** Per the Census Bureau Data API Terms of Service, the exact, unparaphrased sentence "This product uses the Census Bureau Data API but is not endorsed or certified by the Census Bureau." is displayed on the submission detail page beneath the jurisdiction-resolution metadata block — shown once per submission view, not repeated per issue.

**Live DEV sanity check (one public-address run, not a coverage benchmark).** One real Census Geocoder request was made against a public civic address (Burton W. Chace Park, 13650 Mindanao Way, Marina del Rey, CA 90292 — an LA County public park, not a private residence) against a clearly-labeled synthetic/test `Submission` (`title: "[SYNTHETIC TEST — AHJ resolver sanity check, DO NOT USE]"`). Result: `MATCHED`, `stateFips: "06"`, `countyFips: "037"`, `censusDesignatedPlaceFips: "45806"`, `incorporatedPlaceFips` absent — exactly the expected structural signature of unincorporated Marina del Rey territory. The real `resolveStateJurisdiction()`/`resolveMappedJurisdiction()` functions, run against that captured geography, matched the `HUMAN_REVIEWED` Marina del Rey mapping and produced `resolvedJurisdictionId: "us-ca-los-angeles-county"`, `resolutionStatus: "RESOLVED"`, `resolutionSource: "census+curated-mapping"`; these were persisted via the same guarded-`updateMany` write shape `applySubmissionJurisdictionResolution()` uses. The real `confirmSubmissionJurisdiction()` was then invoked once (no second network request — verified by inspecting its imports, which include no `lib/geo/census-provider` dependency) and transitioned the submission to `resolutionStatus: "USER_CONFIRMED"`, `resolutionSource: "user-confirmed"`, with `resolvedJurisdictionId` unchanged. The real `formatJurisdictionDisplay()`/`formatResolutionSourceLabel()`/`getJurisdictionSourceLink()` functions were then run against both the pre- and post-confirmation persisted values (server-side verification, in lieu of interactive browser access) and confirmed: pre-confirmation → `LOCAL_SUGGESTED`, display name "Los Angeles County (unincorporated — Marina del Rey)", source label "Matched to a reviewed Counterparty AHJ mapping," a valid HTTPS LA County source link; post-confirmation → `LOCAL_CONFIRMED`, same display name, source label "Confirmed by user." **Classification: STRONG** — Census returned the expected public geography, FIPS-based mapping resolved the correct LA County candidate, the confirmation lifecycle transitioned safely, and no raw id/FIPS/payload was exposed at any display layer. This is a single manual sanity run against one address, not a coverage benchmark, and not evidence about any other address.

## Geographic Applicability Facts / Coastal Zone Screening

A three-commit foundation milestone (`0bb9a84` "Add submission applicability facts", `921e452` "Resolve coastal applicability facts", and this commit "Expose coastal applicability status") adds a general, closed-registry mechanism for gating a future `LOCAL` rule pack on a geographic fact about the project address — piloted with exactly one fact, whether the address falls inside the California Coastal Act Coastal Zone boundary.

**Data flow.** address → Census-normalized geography + a transient `coordinates` pair (see above) → canonical AHJ resolution (unchanged) → Coastal Zone GIS point-classification query → a persisted `SubmissionApplicabilityFact` row → deterministic `LOCAL` rule-pack gating → `ReviewRulePack` provenance (unchanged; still the sole immutable record of what a Review actually applied).

**`SubmissionApplicabilityFact` — a child table, not a Submission column.** One row per `(submissionId, factKey)`, unique-constrained. Operational and mutable — re-resolved and overwritten on an address change, never snapshotted onto a `Review`. Validated against a closed, application-level registry (`lib/geo/applicability-facts.ts`; `Prisma` enum deliberately avoided so the registry can grow without a migration): `APPLICABILITY_FACT_KEYS` currently `["coastal-zone"]`, and per-key trusted values (`COASTAL_ZONE_FACT_VALUES = ["INSIDE", "OUTSIDE"]`) deliberately exclude `"UNKNOWN"`. `getCoastalZoneStatus()` derives the effective status from whatever rows actually exist: a missing row, an unrelated fact key, or a malformed/untrusted row all resolve to `"UNKNOWN"` — the absence of a row is the ONLY way `UNKNOWN` is ever produced; it is never itself written to the table.

**Coastal Zone GIS provider — fail-closed by construction.** `lib/geo/coastal-zone-source.ts`'s `COASTAL_ZONE_SOURCE` is checked-in, server-controlled configuration (mirroring `AhjMapping`'s `HUMAN_REVIEWED`/`PROVISIONAL` convention) identifying the live government `FeatureServer` endpoint — the Caltrans-hosted `DEA_Coastal_Zone_Boundary` layer exposing the California Coastal Commission's Coastal Zone boundary polygon. Only a `HUMAN_REVIEWED` source config is ever queried at all; a `PROVISIONAL` config's query is never attempted, so this trust gate cannot be bypassed by a request. `lib/geo/coastal-zone-provider.ts` issues a point-intersection query (`geometryType=esriGeometryPoint`, `spatialRel=esriSpatialRelIntersects`, `returnGeometry=false`, minimal `outFields`, `inSR=4326`) against the transient Census-derived coordinate — never the user's address, never full polygon geometry. The parser trusts a non-empty `features` array as `INSIDE` (even alongside an `exceededTransferLimit` truncation signal — at least one confirmed intersecting feature is never made untrustworthy by an incomplete result) and a genuinely complete empty `features` array as `OUTSIDE`; every other shape — a non-object body, an ArcGIS `error` object, a missing/non-array `features` field, or an ambiguous zero-features-with-truncation-signal — fails closed to `ERROR`/`UNKNOWN`, never `OUTSIDE`. A network error, timeout, non-OK response, or unparseable body degrades the same way, never throwing. No raw request URL, coordinate, or response payload is ever logged.

**Persistence — best-effort, race-guarded, never a save failure.** `lib/geo/resolve-submission-jurisdiction.ts` resolves the Coastal Zone fact from the SAME single Census response already fetched for AHJ resolution (never a second Census call) and attaches it to the resolution outcome independently of whether AHJ resolution itself succeeded. `lib/submissions/apply-jurisdiction-resolution.ts` persists a trusted `INSIDE`/`OUTSIDE` result via a short transaction that re-reads the submission's CURRENT address and only upserts the fact if it still matches — a slow GIS result for an address the submission has since moved on from is silently discarded, mirroring the existing `resolvedJurisdictionId` stale-write guard but for a child table with no address column of its own to guard an `updateMany` against directly. An `UNKNOWN`/`ERROR` outcome writes nothing at all — `UNKNOWN` is never a value written to the table (see above).

**Rule-pack gating — a simple ANDed requirement, layered on top of existing gates.** `lib/rules/types.ts`'s `RulePack.applicabilityFacts?: ApplicabilityFactRequirement[]` is a flat list of `{ key: "coastal-zone", equals: "INSIDE" | "OUTSIDE" }` pairs — no OR/NOT/expression trees, no callbacks, no ranges. `lib/rules/select-pack.ts`'s `selectLocalPack()` requires every one of a candidate `LOCAL` pack's own requirements to be satisfied (by a normalized fact map the caller — `lib/jobs/process-review-job.ts` — builds once from the DB read that already fetches `resolvedJurisdictionId`/`resolutionStatus`) IN ADDITION TO the pack's existing cumulative gate: `resolutionStatus === "USER_CONFIRMED"`, a canonical `resolvedJurisdictionId` match, and `reviewStatus === "HUMAN_REVIEWED"` at the pack level. A missing key or an effective `"UNKNOWN"` status fails the requirement closed — never treated as a wildcard match. This field is optional and completely inert for the real California `STATE` pack, which declares none (proven by a dedicated no-regression test). The production `RULE_PACKS` registry contains **zero `LOCAL` packs** as of this milestone's close (asserted by a dedicated regression test) — every gating behavior above is proven only via injected test-only fixture registries (`lib/rules/__tests__/fixtures.ts`), never reachable from real selection.

**Eval coverage.** `BenchmarkCase` gained an optional, synthetic-only `applicabilityFacts` field (`lib/eval/types.ts`), threaded through `runner.ts`'s `runCase()` onto `ReviewInput.applicabilityFacts` exactly like the pre-existing `resolvedJurisdictionId`/`resolutionStatus` fields — never populated from a live GIS call or a human label, and inert against the real registry for the same zero-`LOCAL`-packs reason above. `lib/rules/__tests__/select-pack.test.ts` deterministically proves the full gating matrix against a synthetic fixture pack requiring `coastal-zone: OUTSIDE`: selected for `USER_CONFIRMED` + matching AHJ + `OUTSIDE`; omitted for the same pack + `INSIDE`; omitted when the fact is missing entirely (`UNKNOWN`); omitted for `RESOLVED`-but-not-`USER_CONFIRMED` + `OUTSIDE`; omitted for a non-matching confirmed jurisdiction + `OUTSIDE`; and the real California `STATE` pack is unaffected by `applicabilityFacts` on the context either way. No eval fixture and no test ever calls Census or GIS live.

**UI — a compact, conservative screening fact, never a determination.** The submission detail page renders a "Coastal Zone" row (`Coastal Zone: Inside` / `Coastal Zone: Outside` / `Coastal Zone: Unknown`) next to the existing permitting-authority/jurisdiction metadata, reading the Submission's CURRENT fact via the same `getCoastalZoneStatus()` the selection gate consults. Wording is deliberately restrained — never "Verified," "Officially determined," "Not coastal," or a permit-required-or-not claim — and `Unknown` renders explicitly rather than being omitted, so a fact-less Submission (a GIS outage, a pre-milestone submission, or any other fail-closed path) is never silently misread as "outside." There is no edit/confirm/override control anywhere: this is a server-resolved fact, never a user-assertable value. A one-line note ("Coastal Zone status is a screening result used for rule applicability; boundary-edge cases may require authority review.") and a restrained "Source: California Coastal Commission boundary data" attribution (shown only for a resolved `Inside`/`Outside` fact, never for `Unknown`) accompany it — no endpoint URL, coordinates, or ArcGIS field names are ever surfaced. The printable report includes the same status only when it is a trusted `Inside`/`Outside` (an `Unknown` fact is omitted there, mirroring the report's existing restrained treatment of `UNRESOLVED`/`AMBIGUOUS` jurisdiction states) — this is always the Submission's CURRENT fact, never a per-Review snapshot, and since zero production `LOCAL` packs exist, no Review's applicability has ever actually depended on it.

**Live sanity verification (bounded, budget-capped, not a coverage benchmark).** A capped live check (2 Census Geocoder requests, 2 Coastal Zone GIS requests total, no retries, no Anthropic calls, no persisted DB writes) against two public/civic control addresses confirmed both risks left open at the end of the prior commit: (1) the real Caltrans `FeatureServer` accepts the implemented point-intersection query shape and `outFields` choice — neither control produced an unexpected ArcGIS error shape; (2) the real response shape matches the parser's assumptions — a Marina del Rey waterfront public park (expected `INSIDE`) and an inland East Los Angeles public library (expected `OUTSIDE`) both classified correctly, and the real Census response's `coordinates` sibling field was present and valid for both, confirming the transient-coordinate parser assumption. No adapter change was needed. The same check surfaced, without attempting to fix, a pre-existing and out-of-scope limitation: the checked-in `AHJ_MAPPINGS` registry is deliberately scoped to the Marina del Rey CDP only (see "Jurisdiction / AHJ Resolution" above), so the East Los Angeles control resolved to state-level `us-ca` rather than a local `JurisdictionId` — this is the existing, intentionally narrow mapping registry working as designed, not a Coastal Zone defect, and expanding AHJ mapping coverage remains separate, unstarted, human-review-gated future work.

**Not implemented / explicitly future work.** Additional overlay applicability facts beyond `coastal-zone`, added only when a real rule actually requires one; and the still-separate, still-open tech debt of migrating `STATE`-branch applicability off the free-text `jurisdiction` string onto trusted canonical AHJ identity. Coastal Zone status is a conservative point-classification SCREENING mechanism throughout — explicitly NOT a formal California Coastal Commission boundary determination, and no legally-binding claim is made anywhere in this codebase or its UI. (The first real Los Angeles County `LOCAL` rule pack this section anticipated has since shipped — see "Los Angeles County LOCAL Rule Pack" below.)

## Los Angeles County LOCAL Rule Pack

The first production `LOCAL` rule pack (`Add Los Angeles County ADU rule pack`) — the `RULE_PACKS` registry (`lib/rules/select-pack.ts`) now contains exactly one `LOCAL` pack alongside the existing California `STATE` pack.

**Pack identity.** `lib/rules/los-angeles-county-building-adu.ts` exports `LOS_ANGELES_COUNTY_BUILDING_ADU_PACK`: `id: "los-angeles-county-building-adu"`, `version: "v1"`, `displayName: "Los Angeles County Building ADU"`, `layer: "LOCAL"`, `jurisdiction: "CALIFORNIA"` (no new `JurisdictionCode` — canonical local identity lives on `jurisdictionId`), `jurisdictionId: "us-ca-los-angeles-county"`, `reviewProfileId: "building-adu"`, `reviewStatus: "HUMAN_REVIEWED"`.

**Structural Coastal Zone gate.** The pack declares `applicabilityFacts: [{ key: "coastal-zone", equals: "OUTSIDE" }]` — enforced by the EXISTING `selectLocalPack()`/`applicabilityFactsSatisfied()` gate from the prior Coastal Zone milestone, not new logic. This means the pack is selected only for a Submission whose canonical local AHJ is `us-ca-los-angeles-county`, `resolutionStatus === "USER_CONFIRMED"`, the `building-adu` profile matches, AND the Submission's coastal-zone fact is `OUTSIDE`. Unincorporated East Los Angeles (coastal-zone `OUTSIDE`, per the prior milestone's live sanity check) is the real, currently-reachable non-Coastal path; unincorporated Marina del Rey (coastal-zone `INSIDE`) is intentionally EXCLUDED by this same structural gate, not by prose.

**The one rule.** `rule:california:building-adu:los-angeles-county-rental-duration` ("Los Angeles County ADU/JADU rental duration") — sourced to Los Angeles County Code, Title 22, § 22.140.640(F)(2) ("Duration of Tenancy"), hosted at `library.municode.com` (Los Angeles County is the issuing governmental authority; Municode is only the official online code publisher/host). `legalEffect: "PROJECT_REQUIREMENT"` — a restriction on the applicant/project's own use of the ADU/JADU once rented, not an agency processing limit or an applicant entitlement. The rule requires a rental period of MORE THAN 30 consecutive days once an ADU/JADU is used as a rental — an exact 30-consecutive-day period does not satisfy it; 31+ does. The historical "at least 30 consecutive days" wording used in an older version of this subsection is deliberately never used anywhere in this rule's checked-in text, its tests, or this writeup. The rule does not require an ADU/JADU to be rented, does not prohibit renting one generally, and does not imply every application must state a rental duration — absence of rental-duration information is never itself evidence of a violation. `reviewerGuidance` only supports raising a finding when the submission's own facts AFFIRMATIVELY indicate a conflicting rental duration or use (a stated ≤30-day rental period, an explicit short-term/vacation-rental use, or another explicit conflicting tenancy statement); it explicitly directs the reviewer never to re-litigate Coastal Zone applicability from document text (the pack-level gate already controls whether the rule is supplied at all), to prefer `REVISE_DOCUMENT` only when a conflicting statement is literally already in a submitted document, `PROVIDE_INFORMATION` only when clarification is genuinely needed, and `RESOLVE_WITH_AHJ` when legal/use applicability is genuinely uncertain. `JurisdictionRule` has no field that pins a required remediation `actionType` — this expected behavior is encoded only in `reviewerGuidance` prose, matching the existing California `STATE` pack's convention.

**Source-domain allowlist.** `lib/rules/source-url.ts`'s `ALLOWED_SOURCE_URL_DOMAINS` gained exactly one new exact-match entry, `library.municode.com` — no wildcard/suffix matching, so a lookalike host (e.g. `library.municode.com.evil.example`) is still rejected; HTTPS enforcement and the existing `leginfo.legislature.ca.gov` entry are unchanged.

**Composition, provenance, and evidence — all existing mechanisms, unmodified.** When both the California `STATE` pack and this `LOCAL` pack apply to a review, `selectRulePacks()` returns the SAME deterministic STATE-then-LOCAL order the multi-pack milestone already established (STATE at `position: 0`/`jurisdictionId: null`, LOCAL at `position: 1`/`jurisdictionId: "us-ca-los-angeles-county"`), `composeReviewedRules()` concatenates `[setback, height, rental-duration]` with no merging or "local overrides state" logic, and `validateRulePackRegistry()` continues to enforce global rule-id uniqueness (this rule's id does not collide with either STATE rule's id). `lib/reviews/persist-review.ts`'s existing `deriveRulePackProvenance()`/`persistReviewCore()` persist both `ReviewRulePack` rows atomically exactly as before — the legacy singular `Review.rulePackId`/`rulePackVersion` mirror continues to reflect the `STATE` pack only, never this `LOCAL` pack. The reviewer/evidence path required ZERO new validation code: an invented `rule:california:building-adu:los-angeles-county-rental-duration`-shaped evidence id is rejected by the SAME pre-existing `validateEvidenceRefs()` hallucinated-id check every other evidence type already uses — this rule's id is just one more opaque string in that same trust boundary. `PROMPT_VERSION` remains `v9-remediation` — no prompt wording, output-schema, or evidence-catalog representation change, only expanded curated server-controlled rule content and selection.

**UI/report.** Zero UI code changes were needed. The existing pack-count-agnostic "Rule packs" line (`formatRulePacksLabel()`) and the existing generic `JURISDICTION_RULE` evidence rendering ("Official source" + link, `lib/reviews/format-evidence.ts`) already handle an arbitrary number of applied packs/rules — this was proven true by extending the existing tests for both, not by adding new UI code.

**Not implemented / explicitly future work.** Broad Los Angeles County code coverage beyond this one rule; Coastal Zone/Local Coastal Program rule coverage; additional AHJ mappings beyond the existing Marina del Rey/East Los Angeles CDPs; migrating the `STATE` selector off free-text `jurisdiction` onto canonical geography (separate, already-tracked tech debt); an eventual decision on removing the legacy singular-field mirror; a second `LOCAL` rule or a second `LOCAL` jurisdiction; and the separate, still-unstarted, user-approved bounded real-model sanity check for this specific rule (no Anthropic call was made in this commit).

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

`npm run worker` runs `scripts/review-worker.ts` on a developer machine, and Railway runs the same file with Node directly (see [Runtime and deployment](#runtime-and-deployment)). It starts `runReviewWorker()` (`lib/jobs/review-worker.ts`) with a randomly generated `workerId` and listens for `SIGINT`/`SIGTERM` for graceful shutdown: stop claiming new jobs, let an in-flight job finish.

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

The Anthropic call happens outside any database transaction. Once `runReview()` returns, `persistReviewResultAndCompleteJob()` writes the `Review` row (with nested `ReviewIssue` rows), updates `submission.status`, and transitions the `ReviewJob` to `SUCCEEDED` — all in one `SERIALIZABLE` transaction (`lib/reviews/persist-review.ts`). The transaction computes `revisionNumber` as `COUNT(*) + 1` inside the transaction itself; under `SERIALIZABLE` isolation, Postgres aborts one of two concurrent transactions racing on the same `submissionId` (Prisma error `P2034`) rather than letting both compute the same revision number. On a `P2034` conflict only this transaction is retried, up to 10 times, and the Anthropic call is not repeated. Each wait is random, from zero up to a limit that starts at 100 ms and doubles to at most 1 second (about 6 seconds in total at worst, plus the transactions themselves). Every try counts the revisions and checks job ownership again. Postgres can also report conflicts between unrelated submissions, because it tracks reads by index page, so more than one worker is enough to cause them.

The `ReviewJob → SUCCEEDED` transition inside that same transaction is ownership-guarded: it only applies `WHERE id = job.id AND status = 'RUNNING' AND lockedBy = job.lockedBy AND attempts = job.attempts`. If that guard matches zero rows — meaning this attempt's ownership was already superseded — the transaction throws and rolls back the entire write, including the `Review` and `Submission` update, rather than committing a review under a job it no longer owns.

### Stale recovery and ownership fencing

If a worker dies mid-job, its claimed `ReviewJob` would otherwise stay `RUNNING` forever. `recoverStaleReviewJobs()` finds `RUNNING` jobs whose `lockedAt` is older than a 45-minute threshold and requeues them (or dead-letters them if attempts are exhausted) through the same `failReviewJob()` path used for ordinary failures.

Because reclaiming a stale job is just another `failReviewJob()` call, and every completion or failure path is ownership-guarded on `id + lockedBy + attempts`, a worker whose job was reclaimed out from under it (e.g. it was slow, not actually dead) cannot later commit a review or fail the job on behalf of a newer attempt — its write matches zero rows and is a no-op.

### Known limits: repeated model calls and lost reviews

A finished review exists only in the worker's memory until its save commits. The queue guarantees that at most one review is saved per job, not that Anthropic is called once. A call is repeated, and charged again, when:

- **The worker dies or is killed after the call starts and before the save commits** (crash, out of memory, or a deployment that doesn't allow it enough time to finish). The job stays `RUNNING` until stale recovery requeues it after 45 minutes.
- **The save fails for another reason**, such as a lost database connection or a transaction timeout. Only `P2034` is retried in place.
- **The save conflicts 10 times in a row.**
- **A worker is still alive but takes longer than 45 minutes.** Another worker repeats the review, and the first one's save is refused.

Each of these uses one of the job's 3 attempts. When none are left, the job is `DEAD_LETTER` and there is no review. Storing the model's answer before saving the review would close these gaps, but needs a schema change.

A submission deleted while its review is being saved stays deleted: the save fails on the missing row and everything in it rolls back.

### Runtime and deployment

- **Vercel** runs the Next.js web app: server components, server actions, and the polling read endpoint. It uses Supabase's transaction-pooled connection string, appropriate for many short-lived serverless invocations.
- **Supabase** hosts the Postgres database, including the `review_jobs` table. There is no separate queue infrastructure.
- **Railway** runs the review worker as a long-running Node process, configured as below. It uses Supabase's session-pooled connection string, since a long-lived Prisma client benefits from a persistent session rather than per-query pooling.
- **Anthropic** is called directly from the Railway worker process, not from Vercel.

No Redis, message broker, or other external queue is involved. The queue is a Postgres table polled by a single worker process.

The worker's Railway settings, which live in the dashboard and not in this repository (2026-12-15):

| Setting | Value |
|---|---|
| Builder | Railpack |
| Start command | `exec node --import tsx scripts/review-worker.ts` |
| Region | US East (Virginia) |
| Replicas | 1 |
| `RAILWAY_DEPLOYMENT_OVERLAP_SECONDS` | `0` |
| `RAILWAY_DEPLOYMENT_DRAINING_SECONDS` | `300` |

Don't change the start command to `npm run worker`. On a deployment, Railway sends `SIGTERM` and gives the worker up to 300 seconds to finish its review. In a Linux container, `npm run worker` and `npx tsx` exited within about a second without the worker seeing the signal, which would cut a review off. Running Node directly let it finish. After a deployment, the old worker's log should end with `Review worker … stopped`. A single Anthropic request can take longer than 300 seconds, so deploy when no review is running.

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

## Continuous Integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every pull request and on
every push to `main`, on Node `22.13.0`. After `npm ci` (which also runs
`prisma generate` via `postinstall`), the job runs, in order: `npx prisma
validate`, `npm run lint`, `npx tsc --noEmit`, `npm test` (`vitest run`),
`npm run eval -- --mock --repeat 1`, and `npm run build`. The eval step runs
under `MOCK_REVIEWER=true` and is a smoke test of the harness's fixture
parsing, runner execution, metric calculation, and formatter output — it does
not exercise or gate real model quality.

The workflow sets `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`,
and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` to fake, non-routable placeholder
values so Prisma client generation and the Next.js build can initialize
without a real database or Supabase project. No real secrets are used, and no
live Anthropic or Supabase calls are made by the standard workflow.

Real-model eval benchmarks (`npm run eval` without `--mock`) remain a manual,
separate step — paid, stochastic, and dependent on the live Anthropic API —
and are not run in CI.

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
- **Text/OCR/DOCX extraction, cached per artifact:** PDF artifacts get their text layer extracted once (via `pdfjs-dist`); if none is found, an OCR fallback (`pdfjs-dist` rasterization + `tesseract.js`, capped at 150 pages) runs instead. DOCX artifacts are extracted locally via `mammoth`. All three results are cached on `ArtifactExtraction`, so re-review doesn't re-parse; artifact metadata (label/filename) already covered document-coverage reasoning before this existed and still does for other non-extracted or extraction-unavailable artifacts.
- **Single-user workspace for MVP:** the `WorkspaceMember` join table is already in place; multi-user access requires only new rows and RLS policies.
- **Postgres-backed job queue, no separate broker:** `ReviewJob` is a regular table in the same database. This keeps review execution durable and retryable without adding Redis or another piece of infrastructure.
- **Ownership-guarded job transitions:** every job state change (fail, retry, dead-letter, complete) is scoped to `id + lockedBy + attempts`, not just job id, so a worker that has lost ownership of a job (e.g. after stale-job recovery reclaims it) cannot mutate a newer attempt's state.

## Limitations

- **Content extraction covers PDF and DOCX only.** PDF text-layer extraction (`lib/documents/extract-pdf.ts`), an OCR fallback for no-text-layer PDFs (`lib/documents/extract-pdf-ocr.ts`, `tesseract.js`, capped at 150 pages), and DOCX extraction (`lib/documents/extract-docx.ts`, `mammoth`, capped at a 10 MB compressed upload size) all feed `DOCUMENT_EXCERPT` evidence and are cached on `ArtifactExtraction`. There is no vision/image call: photo/image content that OCR cannot recover as text extracts nothing. Other non-PDF, non-DOCX artifacts (TXT, CSV, XLSX, legacy `.doc`) are never read for content, only their metadata (name, type, size, label).
- **Jurisdiction rule grounding covers a California ADU pilot plus one Los Angeles County local rule.** `jurisdiction` remains a free-text field for STATE-branch matching. A checked-in `STATE` pack provides two `HUMAN_REVIEWED`, server-sourced California state ADU rules for the `building-adu` profile, and a checked-in `LOCAL` pack (see "Los Angeles County LOCAL Rule Pack" above) provides exactly one further `HUMAN_REVIEWED` rule (ADU/JADU rental duration) scoped to the canonical `us-ca-los-angeles-county` AHJ, `USER_CONFIRMED` resolution, and a Coastal Zone status of `OUTSIDE` — matched conservatively, resolving to zero LOCAL rule evidence for any other jurisdiction, unconfirmed resolution, Coastal Zone submission, or profile. `codeReference` — the model's free-form code citation for every OTHER finding — remains unverified, drawn from the model's training knowledge, and should be verified against current local requirements before use in a real permit submission. This is not a nationwide code database, and citing an official source does not mean Counterparty verifies legal compliance or the applicable authority's interpretation.
- **Application-layer ownership only.** Supabase RLS is not enabled. The `workspaceId` filter in Prisma queries is the sole access control boundary.
- **Single-user workspace.** The current implementation assumes one user per workspace. The schema and bootstrap logic support adding team members, but no multi-user UI or invitation flow exists yet.
- **Bounded automatic retries, not guaranteed delivery.** A failed review attempt (Anthropic API error, timeout, or unparseable/invalid JSON) is retried automatically with backoff, up to `maxAttempts` (default 3), before the job lands in `DEAD_LETTER` and requires a manual new request. This is not an exactly-once queue.
- **Permit rules are not authoritative.** Counterparty is a review aid, not a regulatory source. Verdicts and issue flags reflect AI judgment and should be treated accordingly.
- **Address → AHJ resolution covers two human-reviewed local mappings.** California state identity plus unincorporated Los Angeles County (Marina del Rey and East Los Angeles) via two checked-in `HUMAN_REVIEWED` mappings — see "Jurisdiction / AHJ Resolution" above. This is not complete unincorporated LA County coverage; every other address (including other unincorporated LA County CDPs) resolves to `UNRESOLVED`/state-level `us-ca` (no local candidate), never a guess. Resolving Los Angeles County as the local AHJ enables exactly one `LOCAL` rule (ADU/JADU rental duration — see "Los Angeles County LOCAL Rule Pack" above), and only when the submission's Coastal Zone status is `OUTSIDE`; it does not enable any broader local code checking. There is no manual AHJ picker/override yet for an incorrect suggestion — the only remedy today is editing the project address or leaving the candidate unconfirmed.
- **Structured remediation ("What to do next") is guidance, not a guarantee.** An issue's remediation reflects the model's judgment about a reasonable next step, informed by that issue's own evidence and (for `UPLOAD_DOCUMENT`) a server-validated target — it is not a guarantee that following it results in approval, and it does not constitute legal advice. Only `UPLOAD_DOCUMENT.target` is server-validated; the free-form `action` text for every `actionType` remains unverified model output. See "Structured issue remediation" above.

## See Also

- [README](../README.md)
- [Product Requirements](PRD.md)
- [Architecture (historical planning document)](ARCHITECTURE.md)
- [Demo Script](DEMO_SCRIPT.md)
