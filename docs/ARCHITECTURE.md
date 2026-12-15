# Architecture — Counterparty

**This is an earlier planning document.** For the current built system, see
[`docs/TECHNICAL_WRITEUP.md`](TECHNICAL_WRITEUP.md) — this document is kept
as a historical record and is not guaranteed to reflect current code.

## Stack

| Layer | Choice | Rationale |
|-------|--------|-----------|
| Framework | Next.js 16 (App Router) | Full-stack, server components, productizable |
| Database | Supabase (Postgres) | Relational model, RLS-ready for team support, generous free tier |
| ORM | Prisma | Type-safe, strong DX for relational model |
| Auth | Supabase Auth | Already in stack, JWT integrates with Postgres RLS |
| AI | Anthropic Claude API (`@anthropic-ai/sdk`) | Structured review output, best-in-class instruction following |
| UI | shadcn/ui + Tailwind CSS | Polished components with full control |
| Hosting | Vercel | Zero-config Next.js deploy |

## System Overview

```
Browser
  └── Next.js App (Vercel)
        ├── App Router (pages + layouts)
        ├── Server Components (data fetching via Prisma)
        ├── Server Actions (mutations + AI review trigger)
        ├── Supabase Auth middleware (session validation)
        ├── Prisma Client ──> Supabase Postgres
        └── Anthropic SDK ──> Claude API
```

Auth is handled by Supabase Auth. Session cookies are validated in Next.js middleware. All DB access goes through Prisma. AI reviews are triggered from server actions, which call the Anthropic SDK and store structured results in Postgres.

## Ownership Model

Unchanged from prior version. All entities belong to a **Workspace**.

```
User ──< WorkspaceMember >── Workspace ──< [Submission, Review, ReviewIssue]
```

For V1: 1 user, 1 workspace, created automatically at signup.
For V2: add `WorkspaceMember` entries, add RLS policies — no entity schema changes.

Ownership enforcement in V1 is at the application layer: every Prisma query filters by `workspaceId`.

That `workspaceId` always comes from the signed-in user's membership on the server (`getWorkspaceId(user.id)`), never from the request. Every export of a `"use server"` module is a public endpoint that anyone can call with any arguments, so those modules export only actions, and no action takes a workspace, user, or role as a parameter. `lib/actions/__tests__/server-actions.test.ts` checks this, and `e2e-local/isolation.spec.ts` sends forged ids to every action.

## Key Files and Routes

| Path | Purpose |
|------|---------|
| `/app/page.tsx`, `/app/_landing/` | Public landing page (static). Middleware sends signed-in visitors to `/dashboard` |
| `/app/demo/`, `/lib/demo/` | Public read-only demo and its fictional fixtures. Excluded from middleware; must never import auth, Prisma, or server actions (enforced by `import-boundary.test.ts`) |
| `/components/submissions/` | Props-only views shared by the signed-in app and the demo |
| `/lib/reviews/resolved-evidence.ts` | Finds recorded document changes related to a resolved issue. Reports changes only, never a reason for the resolution |
| `/e2e/`, `/playwright.config.ts` | Browser tests (`npm run test:e2e`) |
| `/app/(auth)` | Sign in, sign up, forgot password, reset password, and resend confirmation pages (Supabase Auth) |
| `/app/auth/confirm` | Opens confirmation and reset links from email after a button press; `/app/auth/callback` still accepts links sent before the email templates changed. See "Authentication" in `docs/SECURITY.md` |
| `/lib/auth/` | Redirect allowlist, password policy, error messages, the reset-link check, and the recent-password check |
| `/app/(dashboard)/settings` | Display name, workspace name (owner only), email change, password change, and account deletion |
| `/app/account-deleted` | Public status of one deletion: requested, in progress, or completed |
| `/lib/account-deletion` | Deletion request, steps, same-project check, and the worker's sweep |
| `/lib/users.ts` | Keeps `users.email` in step with Supabase Auth |
| `/app/(dashboard)/layout.tsx` | Main shell: sidebar, nav, workspace bootstrap |
| `/app/(dashboard)/dashboard` | Home: submission counts, critical issues, recent activity |
| `/app/(dashboard)/submissions` | Submission list page |
| `/app/(dashboard)/submissions/new` | Create submission form |
| `/app/(dashboard)/submissions/[id]` | Submission detail: scope, review history, issue list |
| `/lib/db.ts` | Prisma client singleton |
| `/lib/supabase/server.ts` | Supabase Auth server helpers |
| `/lib/workspace.ts` | `getWorkspaceId(userId)` helper |
| `/lib/bootstrap.ts` | Idempotent workspace creation on first login |
| `/lib/actions/submissions.ts` | Server actions: create, update submission |
| `/lib/actions/review.ts` | Server action: trigger AI review, parse, store |
| `/lib/ai/reviewer.ts` | Claude API call + structured output parsing |
| `/components/nav-links.tsx` | Sidebar nav (Dashboard, Submissions) |
| `/lib/eval/` | Eval harness: runs `runReview()` against `evals/cases/` fixtures, computes accuracy/consistency metrics |
| `/scripts/run-eval.ts` | Eval harness CLI (`npm run eval`) |
| `/evals/` | Benchmark case fixtures (`cases/`), run output (`results/`, gitignored), harness docs (`README.md`) |

## Data Model

### Workspace, User, WorkspaceMember
Unchanged. See prior version or `prisma/schema.prisma`.

### Submission
```
id              String           @id @default(cuid())
workspaceId     String
title           String           -- "Kitchen remodel at 123 Main St"
address         String
jurisdiction    String           -- "San Francisco, CA" (free text)
permitType      PermitType
projectType     ProjectType
scopeOfWork     String           -- plain text, full description of proposed work
status          SubmissionStatus @default(DRAFT)
createdAt       DateTime         @default(now())
updatedAt       DateTime         @updatedAt
```

### Review (append-only)
Reviews are never edited. The one exception is account deletion, which removes a workspace's reviews along with everything else in it (see `docs/SECURITY.md`).
```
id              String          @id @default(cuid())
workspaceId     String
submissionId    String
revisionNumber  Int             -- 1, 2, 3… auto-incremented per submission
verdict         ReviewVerdict
summary         String          -- 1–3 sentence AI summary
missingDocs     String[]        -- list of missing documentation items
createdAt       DateTime        @default(now())
```

### ReviewIssue
```
id              String          @id @default(cuid())
reviewId        String
severity        IssueSeverity
category        String          -- "Egress", "Setback", "Fire separation", etc.
description     String          -- what the issue is and why it matters
codeReference   String?         -- "CBC Section 1030.2" — best-effort, not guaranteed
```

### AccountDeletion
One row per deletion request in `account_deletions`: the user and the workspaces only they belonged to, a timestamp per finished step, a claim for the run in progress, and the last error. No foreign keys, so it outlives the rows it deletes. Removed 30 days after completion. RLS is on and the data API roles have no grants.

### Enums
```
SubmissionStatus  DRAFT | PENDING_REVIEW | REVIEWED | NEEDS_REVISION
PermitType        BUILDING | ELECTRICAL | PLUMBING | MECHANICAL | ZONING | GRADING
ProjectType       REMODEL | ADDITION | ADU | NEW_CONSTRUCTION | DECK_PATIO |
                  FENCE_WALL | POOL | DEMOLITION | OTHER
ReviewVerdict     LIKELY_APPROVE | CONDITIONAL | LIKELY_REJECT
IssueSeverity     CRITICAL | MAJOR | MINOR
```

## AI Review Engine

### Flow
1. User clicks "Request Review" on a submission detail page
2. Server action reads the full `Submission` record
3. Calls `lib/ai/reviewer.ts` with submission data
4. `reviewer.ts` builds a structured prompt and calls Claude via `@anthropic-ai/sdk`
5. Parses the JSON response into `{ verdict, summary, missingDocs, issues[] }`
6. Creates one `Review` row + N `ReviewIssue` rows in a transaction
7. Updates `submission.status` to `REVIEWED`
8. Redirects to submission detail page (reviews are now loaded)

### Prompt Strategy (V1)
- System: "You are a residential building plan checker for {jurisdiction}. Review this permit application strictly and identify all likely issues a plan checker would raise. Respond only with valid JSON matching the schema provided."
- User: structured block with permit type, project type, jurisdiction, and full scope of work
- Response schema provided inline in the prompt as a JSON schema comment
- Temperature: 0 (deterministic output for structured data)

### Model Selection
- Default: `claude-sonnet-4-6` (see `REVIEW_MODEL` in `lib/ai/reviewer.ts` for the current value)
- Configurable via env var `REVIEW_MODEL` for testing with stronger models

### Parsing
- Parse AI JSON response in `lib/ai/reviewer.ts`
- If parsing fails: surface a user-facing error, do not create a broken review
- No retry logic in V1 — if it fails, user can re-request

### Eval Harness (Phase 1)
- `lib/eval/` runs the production `runReview()` + `selectProfile()` pipeline
  directly against a small, committed set of synthetic benchmark cases in
  `evals/cases/`, with no DB writes and no auth/workspace involvement.
- Measures: verdict exact-match accuracy + confusion matrix, missing-doc
  precision/recall/F1 (via the same `canonicalizeMissingDocs()` production
  uses), production-validation success rate (does output pass the real
  `validateAndNormalize()`), and cross-run consistency across repeats of the
  same case (built on `computeDelta()`, reused from the revision-compare
  feature rather than duplicated).
- Run via `npm run eval` (`scripts/run-eval.ts`); `--mock` uses the existing
  `MOCK_REVIEWER` flag for a zero-cost smoke test. Output is JSON + Markdown
  written to `evals/results/` (gitignored — run artifacts, not source).
- Phase 1 establishes the current pipeline as a baseline only. See
  `evals/README.md` for full metric definitions and limitations. The case
  set currently has 12 cases. Every judgment-dependent expected label —
  every verdict, and every missing-doc label requiring scope-of-work
  interpretation — has been human-reviewed by the repo owner and is marked
  `HUMAN_REVIEWED`, while mechanically-derived missing-doc labels remain
  `DERIVED_FROM_PROFILE_RULES` by design. Category-level issue detection, a
  dashboard, and prompt-v2/model comparison are deferred to Phase 2.

## V1 Design Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| AI output format | JSON with fixed schema | Structured issues are more useful than prose; easier to display |
| Review storage | Persisted to DB | Avoid re-generating on every load; user can see history |
| File uploads | Deferred to V2 | Avoids Supabase Storage setup; text-only is sufficient for V1 |
| Jurisdiction | Free text | No city database to maintain; AI knows local context from training |
| Code citations | Best-effort | Disclaimer shown in UI: citations are approximate, verify before submitting |
| Mutations | Server Actions | Consistent with existing app patterns |
| Ownership enforcement | Application layer (Prisma `where: { workspaceId }`) | Supabase RLS added in V2 |

## Open Questions

- Should scope of work updates create a new Submission record or just mutate the existing one? (Current plan: mutate in place, revision number tracks review iterations.)
- Should the "Request Review" button be disabled while a review is pending, or allow concurrent requests?
- Should critical-severity issues block the submission status from advancing to "Reviewed"?
