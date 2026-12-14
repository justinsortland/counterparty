# Counterparty

![CI](https://github.com/justinsortland/counterparty/actions/workflows/ci.yml/badge.svg)

Permit review workflow simulator for residential construction and renovation.

## Demo Video

Watch the short walkthrough: [Counterparty Demo](https://www.youtube.com/watch?v=hC9Pf9LV-sg)

## Interactive Demo

The app serves a public landing page at `/` and a read-only demo at `/demo`. The demo needs no account, database, or API key. It uses hand-written, fictional projects and reviews (`lib/demo/fixtures.ts`), so nothing in it is model output. To see it locally, run `npm run local:start` followed by `npm run local:dev` (see [Local Development](#local-development)), then open http://localhost:3000/demo.

## Overview

Getting a residential permit approved is opaque. Most homeowners and small contractors do not know what plan checkers look for, and first submissions routinely get rejected for missing documents, non-compliant scope descriptions, or code violations. Counterparty lets you pressure-test a permit application before you show up at city hall.

Users describe their project, attach relevant documents, and request a review. Claude plays the role of a residential plan checker for the given jurisdiction, returning a structured verdict, a written summary, a list of specific issues with severity ratings and code references, and a list of missing documents. Users can revise their submission and request additional reviews to track their progress across revisions.

The review pipeline is checked against a reproducible benchmark of human-reviewed test cases and repeated-run consistency metrics, rather than relying on spot-checking a single LLM call (see [Evaluation & Reliability](#evaluation--reliability) below).

Counterparty is built for homeowners planning a renovation or addition, and small residential contractors who manage permit applications on behalf of clients.

## Features

- Create permit submissions with title, address, jurisdiction, permit type, project type, scope of work, and optional reviewer context
- Address-based jurisdiction/AHJ (authority-having-jurisdiction) resolution with a reviewed California pilot (state identity plus one human-reviewed Los Angeles County mapping) — not nationwide coverage, and does not by itself enable local-code checking
- Upload and label documents and plan sets as artifacts attached to a submission
- Request an AI review powered by Claude, acting as a residential plan checker for the specified jurisdiction
- Receive a structured verdict (Likely Approve, Conditional, or Likely Reject), a written summary, flagged issues, and a list of missing documents
- Track issues by severity (Critical, Major, Minor) and category, with optional code citations
- Each flagged issue can include structured next-step guidance ("What to do next" — e.g. upload a specific missing document or confirm a requirement with the local authority), not a guarantee of approval
- Build a full revision history across multiple review requests for the same submission
- Compare any two review revisions side by side (stacked on small screens) to see which issues were resolved, which are still open, and which are new, along with any recorded change to the documents a resolved issue cited
- Generate a printable report for any review revision
- Save reusable submission templates to pre-fill the new submission form for common project types
- Dashboard with active submission counts, needs-revision items, critical issue counts, recent submissions, and recent reviews
- Reviewer output accuracy and repeat-run consistency are tracked with an internal evaluation harness (see [Evaluation & Reliability](#evaluation--reliability))

## Screenshots

From the interactive demo, with fictional data.

### Dashboard

![Dashboard](docs/screenshots:dashboard.png)

### Review Detail

![Review detail](docs/screenshots:submission-detail.png)

### Revision Compare

![Revision compare](docs/screenshots:compare-revisions.png)

### Printable Report

![Printable report](docs/screenshots:printable-report.png)

## Evaluation & Reliability

Counterparty's AI reviewer is checked against a small, reproducible benchmark rather than judged by spot-checking output. The benchmark harness (`evals/`) covers 12 hand-authored cases spanning all 9 production review profiles (ADU, new construction, remodel/addition, electrical, plumbing, mechanical, zoning, grading, and generic). Every judgment-dependent expected label — each verdict, and any missing-document label that required interpreting the scope of work — has been internally reviewed by the repo owner against Counterparty's documented review semantics and tagged `HUMAN_REVIEWED`; purely mechanical missing-document labels are tagged `DERIVED_FROM_PROFILE_RULES`. This is an internal review process against this project's own documented rules, not third-party or professional plan-checker validation.

Each case is run 5 times at temperature 0 to measure output stability. Those 5 repeats are correlated, repeated observations of the same case, not independent benchmark examples. Every run is scored on verdict accuracy, missing-document precision/recall/F1, the fraction of responses that survive production's real validation path, and four decomposed consistency signals: verdict pairwise agreement, missing-document set agreement, verdict/severity self-consistency, and full issue-level structural agreement. Each run also records the model, prompt version, and git commit at run time for reproducibility.

This harness drove four rounds of controlled prompt calibration (`v5` → `v8`), documented in full in [`evals/EXPERIMENTS.md`](evals/EXPERIMENTS.md). Verdict accuracy rose from 56.7% at the `v5` baseline to 76.7% at the clean `v8` rerun, the experimental arc's final tested endpoint. Missing-document F1 held at 100% across every recorded run, and production-validation success held at 100% across the clean v5, v6, v7, and v8 reruns. The lone exception was the first v8 attempt, a separately tracked run confounded by response truncation. Production-validation success dropped to 82% on that run, which is not counted as part of the clean v8 result. Failure analysis across the arc identified severity over-escalation as the dominant residual failure mode: the model treated unconfirmed or hypothetical conditions as blocking findings, concentrated in a small set of "complete documentation" cases. Production has since moved to `v7r`, a reviewed reconstruction of the best-evidenced `v7`-lineage severity calibration. It was not independently re-run through this benchmark as a new formal round, so the 76.7% figure describes the `v8` experimental endpoint, not a current score for `v7r`.

The original blended consistency metric looked close to 0% at first, which read as near-total model nondeterminism. Decomposing it into the four signals above showed verdict and missing-document outputs were actually 97-100% stable across repeats: the low blended number mostly reflected fine-grained issue-text and category wording churn between runs, not the model changing its underlying judgment.

Real-model benchmark runs (`npm run eval` without `--mock`) call the live Anthropic API and remain a manual, separate step: they are paid, stochastic even at temperature 0 across model or infra changes, slower than the mocked path, and depend on an external service, so they are not part of the automated CI workflow. CI instead runs a mocked smoke test of the harness plumbing only — see [Testing and CI](#testing-and-ci) below.

See [`evals/README.md`](evals/README.md) for full benchmark methodology and metric definitions, [`evals/EXPERIMENTS.md`](evals/EXPERIMENTS.md) for the complete frozen `v5`→`v8` experiment history, and [`docs/TECHNICAL_WRITEUP.md`](docs/TECHNICAL_WRITEUP.md) for how the eval harness fits into the current architecture.

## Tech Stack

| Layer | Technology | Purpose |
|---|---|---|
| Framework | Next.js 16 (App Router) | Full-stack React with server components and server actions |
| Language | TypeScript | End-to-end type safety |
| UI | Tailwind CSS + shadcn primitives | Utility-first styling with accessible component base |
| Auth | Supabase Auth | Session management via JWT and cookie middleware |
| Database | Supabase Postgres | Relational storage for submissions, reviews, artifacts, and templates |
| ORM | Prisma | Type-safe DB access with migration support |
| AI | Anthropic Claude | Structured permit review output with zero-temperature JSON responses |
| Hosting | Vercel | Zero-config Next.js deployment |

## Local Development

Local development runs against a private copy of Supabase in Docker, on your own machine. It needs no Supabase account and no Anthropic key, and it doesn't touch any hosted project.

### Prerequisites

- Node.js 22.13.0 (matches CI; also compatible with Node 20.16+ per `pdfjs-dist`'s current `engines.node` requirement, `>=20.16.0 || >=22.3.0`)
- [Docker Desktop](https://docs.docker.com/desktop/) (tested with 28.0.4), with about 6 GB of free disk space
- [Supabase CLI](https://supabase.com/docs/guides/local-development) 3.6 or later (tested with 3.6.0)

### Quick start

```bash
git clone <repo-url>
cd counterparty
npm install
npm run local:start   # the first run downloads the images and can take over 20 minutes
npm run local:dev     # the app and the review worker, until you press Ctrl+C
```

1. Open `http://localhost:3000` and sign up with any address, such as `me@example.test`, and a password of at least 15 characters. Use `localhost`, not `127.0.0.1`, or sign-in won't carry across pages.
2. Open Mailpit at `http://127.0.0.1:54324`, click the confirmation link, and press **Confirm email**. Any browser works. No real email is sent. Password reset emails arrive in Mailpit the same way.
3. Optionally, add sample data: `DEMO_EMAIL=me@example.test npm run local:seed`.

For about 10 seconds after `npm run local:start`, Supabase may send emails with its default templates, whose links only work in the same browser. Wait a moment before signing up.

### Commands

| Command | What it does | Local data |
|---------|--------------|------------|
| `npm run local:start` | Starts the containers, checks their ports, and applies Prisma migrations | Kept |
| `npm run local:dev` | Runs Next.js and the review worker | Kept |
| `npm run local:seed` | Adds the demo data (see [Demo Data](#demo-data)) | Adds to it |
| `npm run local:test` | Runs the integration tests (see [Testing and CI](#testing-and-ci)) | Removes only its own test accounts |
| `npm run local:status` | Lists the containers, ports, and addresses | Kept |
| `npm run local:stop` | **Stops** the containers | **Kept** for the next start |
| `npm run local:reset` | **Deletes** every local account, submission, and file, then starts again | **Deleted permanently** |

### How the Docker setup works

**Images** are read-only packages of software, downloaded once. **Containers** are running copies of images. They are disposable: stopping the stack removes them, and starting it creates new ones. The stack has eight:

| Container | Role | Address on your machine |
|-----------|------|-------------------------|
| `supabase_kong_…` | Gateway that routes requests to Auth, Storage, and the data API | `127.0.0.1:54321` |
| `supabase_db_…` | Postgres 17 | `127.0.0.1:54322` |
| `supabase_studio_…` | Web page for browsing the database | `127.0.0.1:54323` |
| `supabase_inbucket_…` | Mailpit, which catches all email | `127.0.0.1:54324` |
| `supabase_auth_…` | Accounts and sessions | Through the gateway |
| `supabase_storage_…` | Uploaded files | Through the gateway |
| `supabase_rest_…` | Data API, which Studio and the gateway expect. Counterparty doesn't use it | Through the gateway |
| `supabase_pg_meta_…` | Database details for Studio | None |

**Volumes** hold the data that must outlive a container. `supabase_db_counterparty-local` holds the database and `supabase_storage_counterparty-local` holds uploaded files. This is why `local:stop` is safe and `local:reset` is not: stopping removes containers, resetting also removes these volumes.

**Networks** let containers reach each other by name. These share one called `counterparty-local`.

**Ports** connect a container to your machine: `127.0.0.1:54322->5432/tcp` means port 54322 here reaches port 5432 in the container. Docker normally publishes ports to every device on your network. The `counterparty-local` network limits them to `127.0.0.1`, and every `local:*` command that uses the stack refuses to continue if it finds one that isn't.

Next.js and the worker run directly on your machine, not in containers.

To look around:

```bash
npm run local:status
docker ps                                         # running containers and ports
docker logs supabase_auth_counterparty-local      # one container's log
docker exec -it supabase_db_counterparty-local psql -U postgres
docker volume ls                                  # saved data
docker network inspect counterparty-local
docker stats                                      # memory and CPU
docker system df                                  # disk space
```

Avoid `docker volume prune --all` and `docker system prune --volumes` while the stack is stopped. They can delete its data.

### Configuration

The stack is configured in `local/supabase/config.jsonc`. It sits in its own folder so the Supabase CLI never sees the root `.env`. Don't run `supabase link` in this repo.

`scripts/local.ts` reads the addresses and keys from the running containers each time and passes them to the app. It doesn't use values from `.env` files, and it writes nothing to disk. Reviews use the mock reviewer, so the result is a fixed sample.

The app still looks up addresses with the US Census Geocoder when you save a submission. That is the only outside service a local session should contact.

If port 3000 or a 5432x port is in use, stop the other program first. If you change `config.jsonc`, run `local:stop` and then `local:start`.

### Safety checks

On a developer machine, these refuse to run unless the database and Supabase addresses point to that machine:

- `npm run dev` and `npm start`
- `npm run worker`
- `npm run db:seed`
- Prisma commands that use a database, such as `migrate`, `db push`, and `studio`

Missing settings also count as a refusal. Vercel and Railway are recognized by their own variables on Linux with no `.env` file, so deployments aren't affected. The check is in `lib/safety/environment.ts`. It doesn't cover one-off scripts that import `lib/db.ts` directly.

To use a hosted project on purpose, name its exact host for that one command:

```bash
COUNTERPARTY_ALLOW_REMOTE_HOST=<host from the refusing variable> <command>
```

Don't put this variable in a file or a shell profile.

Prisma commands don't load `.env` in this repo, because `prisma.config.ts` is present. Set `DATABASE_URL` and `DIRECT_URL` in the shell when you run one by hand.

### Environment variables for a deployment

```bash
DATABASE_URL=your_supabase_pooled_connection_string
DIRECT_URL=your_supabase_direct_connection_string
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=your_supabase_publishable_key
SUPABASE_SERVICE_ROLE_KEY=your_supabase_secret_key   # server only; must be from the same project
ANTHROPIC_API_KEY=your_anthropic_api_key

# Optional
REVIEW_MODEL=claude-sonnet-4-6   # the default
MOCK_REVIEWER=true               # skip Anthropic and return a fixed sample review
ACCOUNT_DELETION_ENABLED=true    # show the Danger Zone; Vercel production only (see docs/SECURITY.md)
```

Account deletion stays off unless `ACCOUNT_DELETION_ENABLED` is `true`, and even then only on Vercel production or a machine whose database and Supabase are local. `npm run local:dev` turns it on for the Docker stack. The worker finishes pending deletions whatever the flag says, so it must run with the same Supabase project as the app.

Supabase also needs a private Storage bucket named `artifacts`, and `https://<your-domain>/auth/callback` in the Auth redirect URLs.

## Testing and CI

GitHub Actions (`.github/workflows/ci.yml`) runs the same deterministic checks below on every pull request and on every push to `main`:

```bash
npx prisma validate                  # schema validity, no DB connection
npm run lint
npx tsc --noEmit
npm test                             # vitest run
npm run eval -- --mock --repeat 1    # eval harness smoke test, mocked model
npm run build
npm run test:e2e                     # Playwright, desktop and mobile
```

The browser tests (`e2e/`) cover the landing page, the demo, revision comparison, filters, reports, and redirects from private pages. They build and serve the app themselves with placeholder values that point at closed local ports, so they cannot reach a real database, Supabase project, or Anthropic account. Install the browser once with `npx playwright install chromium`. The run leaves a build with placeholder values in `.next`, so run `npm run build` again before `npm start`. Signed-in pages are covered by the integration tests below.

Signed-in flows have separate integration tests (`e2e-local/`), which need the Docker stack and don't run in CI:

```bash
npm run local:start
npm run local:test    # stop local:dev first; both use port 3000
```

They cover database permissions, sign-up with email confirmation, sessions, separation between users, private file storage, PDF extraction, the review worker, two workers sharing a queue, and account deletion, including races and Supabase failures injected by `e2e-local/faults.mjs`. Anthropic is replaced by a stand-in server on your machine. Connections from the app and worker to anything outside your machine are blocked and recorded.

The eval harness step runs with `MOCK_REVIEWER=true` (via `--mock`). It is a plumbing/regression smoke test that checks fixture parsing, runner execution, metric calculation, and formatter output — it does not measure real model quality, since mock mode always returns one fixed hardcoded response. Real-model benchmark runs are a separate manual step (see [Evaluation & Reliability](#evaluation--reliability) above).

CI uses no real application secrets, makes no paid Anthropic API calls, and makes no live Supabase calls. `DATABASE_URL`, `DIRECT_URL`, `NEXT_PUBLIC_SUPABASE_URL`, and `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` are set to fake, non-routable placeholder values in the workflow so Prisma client generation and the Next.js build can initialize without a real database or Supabase project.

## Demo Data

The repo includes a seed script that creates a realistic demo dataset so you can explore every surface of the app without manually creating submissions.

**Before running the seed, log in to the app at least once.** The seed script looks up the local workspace that was bootstrapped at login. If no workspace exists, the script will exit with an error.

Once logged in, run:

```bash
DEMO_EMAIL=you@example.test npm run local:seed
```

The seed creates:

- 5 demo submissions across a range of permit types, project types, and statuses (Draft, Needs Revision, Reviewed)
- 3 submission templates pre-loaded for common project types
- 8 artifacts attached to submissions as representative plan sets
- 4 AI reviews with a full set of issues, missing documents, and verdicts
- Revision history on the ADU submission (2 revisions) to support the compare page and report page

The seed is idempotent. Running it again after a full seed will print "Demo data already seeded" and exit. If a previous run was interrupted, the script will clean up the partial data and reseed from scratch. Existing non-demo submissions and data in your workspace are not affected.

## Demo Walkthrough

This walkthrough uses the data created by `npm run local:seed`.

**1. Dashboard**

Open the dashboard at `/dashboard`. The stat cards show the number of active submissions, submissions needing revision, and open critical issues. The "Needs Attention" table lists submissions with outstanding issues. Recent submissions and recent reviews are shown below.

**2. Submissions list**

Navigate to Submissions. All 5 demo submissions are listed with their permit type, status badge, review count, and last-updated date. Use the search and sort controls to filter.

**3. Submission detail: 1847 Castro St ADU**

Click "1847 Castro St ADU". This submission has two review revisions. The detail page leads with the latest verdict, recommended next steps, and findings. Attachments, expected documents, project information, and earlier reviews sit beside or below it. The verdict progressed from Likely Reject (Rev 1) to Conditional (Rev 2) as issues were resolved.

**4. Compare revisions**

From the submission detail page, click "Compare revisions". The compare page shows a side-by-side diff of two review revisions: which issues were resolved, which remain, and which are new. This is the primary tool for tracking progress across revision cycles.

**5. Printable report**

From the submission detail page, click "Print report". The report page renders a formatted summary suitable for printing or saving as a PDF. Use the Print button to export it.

**6. Templates**

Navigate to Templates. Three pre-loaded templates are available: Standard ADU, Kitchen/Bath Remodel, and Electrical Panel Upgrade. Click "Use template" on any template to pre-fill the new submission form with reusable scope of work language, jurisdiction, permit type, and project type.

**7. New submission**

Click "New Submission" from the dashboard or submissions list. Select a template or fill in the fields manually. After creating the submission, attach any documents as artifacts with labels, then request a review from the detail page.

## Limitations

- Counterparty is a permit review workflow prototype and is not connected to any real permitting authority or filing system.
- AI review findings and code citations are intended as review assistance. They should be verified against the applicable code before use in a real permit submission. Code references are best-effort and should be verified against current local requirements before use in a real submission.
- Document uploads attach file metadata to the submission and provide document labels to the AI reviewer. PDF uploads get their text layer extracted and cached, falling back to OCR (capped at 150 pages) when no text layer is present; DOCX uploads get their text extracted and cached locally (capped at a 10 MB compressed upload size). The reviewer can cite short excerpts of that text as evidence — shown as page-numbered excerpts for PDFs and as numbered excerpts (no page numbers) for DOCX. Other file types, or a scanned PDF above the OCR page limit, contribute metadata only.
- Jurisdiction-grounded rule evidence currently covers a California accessory dwelling unit (ADU) pilot: two human-reviewed state rules (setback, height), plus one human-reviewed Los Angeles County local rule (ADU/JADU rental duration), each with official-source citations, matched conservatively by jurisdiction/AHJ and permit profile. Versioned state/local jurisdiction rule composition with geographic applicability gating means the Los Angeles County rule only applies for a confirmed Los Angeles County authority outside the California Coastal Zone. Outside this pilot, the AI reasons from training knowledge about the stated jurisdiction, and its code citations remain unverified suggestions, not official-source citations. Reviews record versioned rule-pack provenance per revision (a compact "Rule packs" line on the review detail and report pages).
- Address-based jurisdiction/AHJ resolution covers California state identity plus two human-reviewed local mappings (unincorporated Los Angeles County, via the Marina del Rey and East Los Angeles areas). Every other address resolves to no local authority, not a guess. Resolving Los Angeles County as the local authority enables exactly one local rule (the ADU/JADU rental-duration rule above, gated on Coastal Zone status) — it does not enable broader local code checking.
- The app is scoped to a single user per workspace in its current form. Multi-user and team workspace features are planned for a future version.

## Roadmap

Selected improvements planned for future versions:

- Photo/image content understanding, and content understanding for other non-PDF, non-DOCX document formats (TXT, CSV, XLSX, legacy `.doc`) — text-layer and scanned-PDF OCR extraction, and DOCX extraction, already exist
- Jurisdiction database with pre-loaded local requirements by city and county
- Code book references linked to actual published code sections
- Multi-user workspace access for permit expediters and small teams
- Submission export as a formatted PDF cover letter for use with the real application packet

## Internal Docs

- [Technical Writeup](docs/TECHNICAL_WRITEUP.md): current implementation reference
- [Eval Harness](evals/README.md): benchmark methodology and metric definitions
- [Eval Experiment History](evals/EXPERIMENTS.md): frozen v5→v8 prompt-calibration experiment record
- [Demo Script](docs/DEMO_SCRIPT.md): walkthrough guide for recording or live demos
- [Database Access](docs/SECURITY.md): permissions, production rollout, and rollback
- [Product Requirements](docs/PRD.md)
- [Architecture](docs/ARCHITECTURE.md): historical planning document; may not reflect the current implementation
- [Tasks](docs/TASKS.md)
