import Anthropic from "@anthropic-ai/sdk";
import type { IssueSeverity, PermitType, ProjectType, ReviewVerdict } from "@prisma/client";
import type { ReviewProfile } from "./review-profiles";
import { computeCoverage, canonicalizeMissingDocs } from "./document-coverage";
// Checked-in, server-only jurisdiction rule-pack foundation (lib/rules/*.ts)
// — pure data + deterministic selector/gate functions, no DB/Supabase
// dependency, so importing it here does not compromise reviewer.ts's
// DB-free loadability (see the ExtractedPage type-only-import comment
// below). buildJurisdictionRuleItems() below is the ONLY place these are
// used — reused as-is, never reimplemented. Commit 3 (reader/eval
// provenance): defaultJurisdictionRules()'s fallback now goes through the
// SAME multi-pack selector/composer the runtime worker path uses
// (selectRulePacks()/composeReviewedRules()) instead of the old
// single-pack selectRulePack()/getReviewedRules() pair — closing the gap
// where the eval harness (the only real caller of this fallback) never
// exercised multi-pack composition.
import { selectRulePacks } from "../rules/select-pack";
import type { NormalizedApplicabilityFacts } from "../rules/select-pack";
import { composeReviewedRules } from "../rules/reviewed-rules";
import type { JurisdictionRule } from "../rules/types";
// Type-only import — erased at compile time, no runtime dependency on
// pdfjs-dist or any extraction logic. reviewer.ts only ever CONSUMES
// Commit 1's already-extracted/cached ExtractedPage[] shape (threaded
// through via ArtifactMeta.extractedPages below); it never extracts,
// downloads, or queries Supabase Storage itself.
import type { ExtractedPage } from "../documents/extract-pdf";
// Type-only import — erased at compile time, same convention as
// lib/rules/select-pack.ts's own SelectRulePacksContext.resolutionStatus
// field. Used only by ReviewInput.resolutionStatus below (Commit 3).
import type { ResolutionStatus } from "@prisma/client";

// ---------------------------------------------------------------------------
// Provenance constants — bump PROMPT_VERSION whenever the prompt changes
//
// "The prompt" here means any of: the prompt wording itself
// (buildSystemPrompt()/buildUserMessage()), the structured reviewer output
// contract (the JSON schema the model is instructed to return, or how
// validateAndNormalize() parses/validates it), OR evidence-catalog
// semantics/representation supplied to the model (buildEvidenceCatalog()'s
// item types/IDs/ordering, or how formatEvidenceCatalog() presents them).
// A change to any of these three can change what the model is asked to do
// or how its output is interpreted, so old and new reviews are no longer
// directly comparable without knowing which prompt version produced them.
// This is already the de facto convention (see the current value's name);
// this comment makes it explicit. Not affected by review PROFILE content
// changes (lib/ai/review-profiles.ts) — those are tracked separately via
// REVIEW_PROFILES_VERSION.
// ---------------------------------------------------------------------------

export const REVIEW_MODEL = process.env.REVIEW_MODEL ?? "claude-sonnet-4-6";
export const PROMPT_VERSION = "v9-remediation";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Structured issue remediation — Commit 1 of the remediation/correction-
// guidance milestone.
//
// A single, optional "what should the applicant/reviewer do next about THIS
// issue" instruction. actionType is a small, strictly typed taxonomy —
// validated here in application code and never persisted as an arbitrary
// model-authored string (see ReviewIssue.remediationActionType in
// prisma/schema.prisma: a nullable String column, not a Prisma enum, chosen
// for forward-compatibility of a still-young taxonomy — NOT weaker
// validation). Deliberately minimal by PM decision: no verification flag, no
// owner/assignee, no due date, no workflow status, no task id, no multiple
// remediation steps, no free-form metadata bag. Remediation inherits the
// parent issue's own evidenceRefs/evidence (see ParsedIssue below) — there is
// no separate remediation-specific evidence snapshot.
// ---------------------------------------------------------------------------

export type RemediationActionType =
  | "UPLOAD_DOCUMENT"
  | "REVISE_DOCUMENT"
  | "PROVIDE_INFORMATION"
  | "RESOLVE_WITH_AHJ"
  | "NO_ACTION";

export type IssueRemediation = {
  actionType: RemediationActionType;
  action: string;
  target?: string;
};

export type ArtifactMeta = {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  documentLabel?: string | null;
  // The real Artifact.id (Prisma `Artifact.id`), when the caller has it —
  // threaded through by the worker's DB query (process-review-job.ts) so
  // evidence-catalog artifact IDs can be genuinely stable/DB-backed rather
  // than positional. Optional because callers that build a ReviewInput
  // without a backing DB row (e.g. the eval harness's synthetic
  // BenchmarkCase fixtures) never have one — buildEvidenceCatalog() falls
  // back to a positional ID in that case (see there for details).
  artifactId?: string;
  // Cached, server-extracted page/chunk text for this artifact (Commit 1's
  // ExtractedPdf.pages shape — lib/documents/extract-pdf.ts), threaded
  // through by the worker (process-review-job.ts) ONLY when this artifact's
  // cached ArtifactExtraction (lib/documents/ensure-artifact-extraction.ts)
  // has status SUCCEEDED and structurally valid pages. Absent/undefined
  // for: UNAVAILABLE extraction (unsupported MIME type, encrypted, no text
  // layer, parse failure), extraction that hasn't run, and every caller
  // with no real backing Artifact row (e.g. the eval harness's synthetic
  // BenchmarkCase fixtures — see lib/eval/types.ts). Also requires
  // `artifactId` to be set (DOCUMENT_EXCERPT evidence IDs are keyed on the
  // real Artifact.id — see buildEvidenceCatalog() below); a caller that
  // somehow set extractedPages without artifactId would simply not get
  // excerpt evidence for that artifact. buildEvidenceCatalog() only ever
  // READS this field to build DOCUMENT_EXCERPT evidence — it never
  // extracts, re-derives, or fetches it.
  //
  // Commit 2 (DOCX): this same field also carries DOCX-sourced chunks, using
  // the identical ExtractedPage[] shape extract-docx.ts persists for
  // storage-compatibility with the PDF path — but for a DOCX artifact, every
  // page's pageNumber is DOCX_PLACEHOLDER_PAGE_NUMBER (extract-docx.ts), a
  // fixed internal storage placeholder, NOT a real page number.
  // buildEvidenceCatalog() distinguishes "this artifact's extractedPages are
  // page-addressable" from "this artifact's extractedPages are chunk-only
  // (no real page numbers)" using mimeType above (see DOCX_MIME_TYPE below)
  // — never by inspecting pageNumber itself — and must never let the
  // placeholder leak into a DOCUMENT_EXCERPT id or label.
  extractedPages?: ExtractedPage[];
};

export type ReviewInput = {
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  scopeOfWork: string;
  reviewContext: string | null;
  artifacts: ArtifactMeta[];
  profile: ReviewProfile;
  // Commit 2 (multi-pack composition): the exact, already-composed ordered
  // rule list actually supplied to this review — computed ONCE by the
  // caller via lib/rules/select-pack.ts's selectRulePacks() +
  // lib/rules/reviewed-rules.ts's composeReviewedRules(), so that same
  // computation drives both this evidence catalog AND the caller's
  // persisted ReviewRulePack provenance (see lib/reviews/persist-review.ts)
  // — never independently re-derived here. Optional/undefined for callers
  // that predate multi-pack wiring (e.g. the eval harness's synthetic
  // ReviewInput fixtures, and reviewer.test.ts's existing single-pack
  // coverage) — buildJurisdictionRuleItems() below falls back to the
  // original single-pack selectRulePack()/getReviewedRules() path in that
  // case, preserving its exact prior behavior byte-for-byte.
  jurisdictionRules?: JurisdictionRule[];
  // Commit 3 (reader/eval provenance): trusted-resolver fields consulted
  // ONLY by defaultJurisdictionRules()'s FALLBACK path below (i.e. only
  // when jurisdictionRules above is absent) to build the SelectRulePacksContext
  // selectRulePacks()'s LOCAL branch needs. The real runtime path
  // (process-review-job.ts) always supplies jurisdictionRules directly and
  // never reaches this fallback, so these two fields play no role there —
  // they exist for the eval harness (lib/eval/runner.ts's runCase()), which
  // calls runReview() without a precomputed jurisdictionRules list. Absent/
  // undefined defaults to { resolvedJurisdictionId: null, resolutionStatus:
  // "UNRESOLVED" } inside defaultJurisdictionRules() — the same "nothing
  // trusted resolved" shape selectRulePacks()'s LOCAL branch already treats
  // as non-eligible. Never populated from raw address/jurisdiction text —
  // same trust boundary selectRulePacks() already enforces at runtime.
  resolvedJurisdictionId?: string | null;
  resolutionStatus?: ResolutionStatus;
  // Commit 2 (Coastal Zone applicability-fact gating) — same fallback-only
  // consumption as resolvedJurisdictionId/resolutionStatus above: read ONLY
  // by defaultJurisdictionRules()'s fallback to build the
  // SelectRulePacksContext selectRulePacks()'s LOCAL branch needs. Absent
  // defaults to selectRulePacks() seeing no applicability facts at all
  // (every fact effectively UNKNOWN) — the same fail-closed default the
  // production runtime path already applies for a submission with no fact
  // rows. Never populated from raw model output or a live GIS call here —
  // only ever synthetic, test-authored facts (lib/eval/types.ts's
  // BenchmarkCase).
  applicabilityFacts?: NormalizedApplicabilityFacts;
};

export type ParsedIssue = {
  severity: IssueSeverity;
  category: string;
  description: string;
  // Unverified model-generated text (e.g. "CBC Section 1030.2") — not
  // grounded evidence. Behavior unchanged by the evidence-grounding contract
  // introduced below; do not confuse this with evidenceRefs.
  codeReference: string | null;
  // IDs from the EvidenceItem catalog built for this call (see
  // buildEvidenceCatalog()) that support this issue. Every issue must carry
  // at least one valid ref — enforced by validateAndNormalize(), not merely
  // by this type declaration.
  evidenceRefs: string[];
  // Resolved EvidenceItem objects for this issue's (validated) evidenceRefs,
  // in evidenceRefs order. NOT populated by validateAndNormalize() itself —
  // validateAndNormalize() only has the valid-ID set, not the full catalog.
  // runReview() populates this after validateAndNormalize() succeeds, by
  // looking up each ref against the SAME evidenceCatalog built for that call
  // (see runReview() below). Absent/undefined for results that bypass
  // validateAndNormalize() entirely (e.g. MOCK_REVIEWER's MOCK_RESULT).
  evidence?: EvidenceItem[];
  // What the applicant/reviewer should do next about THIS issue, or null for
  // a genuinely informational issue with no applicant correction required.
  // See IssueRemediation above and validateRemediation() below for the
  // validation/coercion contract; unlike evidenceRefs, a structurally
  // invalid remediation object degrades to null rather than failing the
  // whole review (matches this file's existing coercion behavior for other
  // non-evidence fields like category/codeReference). Optional (like
  // evidence above) so pre-existing ParsedIssue-shaped literals that predate
  // this field (e.g. MOCK_REVIEWER-shaped test fixtures) keep compiling
  // unchanged — persist-review.ts treats an absent remediation identically
  // to an explicit null.
  remediation?: IssueRemediation | null;
};

// ---------------------------------------------------------------------------
// Evidence catalog
//
// Phase-1 evidence grounding: catalog entries are built from structured
// facts already present on a given call's ReviewInput — Submission fields,
// Artifact metadata/labels, and deterministic document-coverage/requirement
// facts from computeCoverage()/requiredDocuments.
//
// Phase-2 evidence grounding (this commit): catalog entries can also include
// DOCUMENT_EXCERPT items built from cached, server-extracted document text
// already threaded through on ArtifactMeta.extractedPages (see
// buildDocumentExcerptItems() below) — never fetched, extracted, or OCR'd
// here. No jurisdiction-code citations are involved either way; codeReference
// remains unverified free-form model text (see ParsedIssue above).
// ---------------------------------------------------------------------------

export type EvidenceItem = {
  id: string;
  type: "SCOPE_FACT" | "ARTIFACT" | "DOCUMENT_REQUIREMENT" | "DOCUMENT_EXCERPT" | "JURISDICTION_RULE";
  label: string;
  value?: string;
  // Server-controlled official-source metadata for a JURISDICTION_RULE item
  // ONLY — populated exclusively from the checked-in rule pack (lib/rules/
  // *.ts's JurisdictionRule.sourceUrl/sourceName), never from model output
  // (the model never returns or constructs a URL — see buildSystemPrompt()'s
  // jurisdiction-rule guidance). Both fields are optional so every
  // EvidenceItem literal for the four pre-existing types, and any
  // historical persisted evidence JSON predating this commit, continue to
  // satisfy this type/parse unchanged (see lib/reviews/format-evidence.ts's
  // parseEvidenceItems(), which is untouched by this commit — UI rendering
  // of these two fields is Commit 3's job). Two separate fields (not one
  // metadata bag) because they are two genuinely distinct, already-typed
  // pieces of server data on JurisdictionRule itself (sourceName vs.
  // sourceUrl), not an arbitrary/growing set.
  sourceUrl?: string;
  sourceName?: string;
};

export type ReviewResult = {
  verdict: ReviewVerdict;
  summary: string;
  missingDocs: string[];
  issues: ParsedIssue[];
  rawPayload: object;
};

// Plain-data shape of the submission fields needed to build a ReviewInput —
// deliberately not the Prisma `Submission` model type, so this file stays
// DB-free.
export type ReviewInputSubmission = {
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  scopeOfWork: string;
  reviewContext: string | null;
  artifacts: ArtifactMeta[];
};

// ---------------------------------------------------------------------------
// Input builder
// ---------------------------------------------------------------------------

// Pure, DB-free mapping from loaded submission data + a selected profile to
// the ReviewInput runReview() expects. Extracted from the inline object
// literal previously built in requestReview() — same field mapping, same
// defaults, no derivation logic changed.
export function buildReviewInput(
  submission: ReviewInputSubmission,
  profile: ReviewProfile,
  // Optional third param — see ReviewInput.jurisdictionRules's doc comment.
  // Omitted entirely by every pre-existing call site (unaffected); the
  // worker (process-review-job.ts) is the only caller that passes it,
  // having computed it once via selectRulePacks()/composeReviewedRules().
  jurisdictionRules?: JurisdictionRule[]
): ReviewInput {
  return {
    title: submission.title,
    address: submission.address,
    jurisdiction: submission.jurisdiction,
    permitType: submission.permitType,
    projectType: submission.projectType,
    scopeOfWork: submission.scopeOfWork,
    reviewContext: submission.reviewContext,
    artifacts: submission.artifacts,
    profile,
    jurisdictionRules,
  };
}

// ---------------------------------------------------------------------------
// Label maps (used in prompt — not for display)
// ---------------------------------------------------------------------------

const PERMIT_TYPE_LABELS: Record<PermitType, string> = {
  BUILDING: "building",
  ELECTRICAL: "electrical",
  PLUMBING: "plumbing",
  MECHANICAL: "mechanical (HVAC)",
  ZONING: "zoning / land use",
  GRADING: "grading / drainage",
};

const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  REMODEL: "kitchen or bathroom remodel",
  ADDITION: "room addition",
  ADU: "accessory dwelling unit (ADU)",
  NEW_CONSTRUCTION: "new construction",
  DECK_PATIO: "deck or patio",
  FENCE_WALL: "fence or retaining wall",
  POOL: "pool or spa",
  DEMOLITION: "demolition",
  OTHER: "general construction project",
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Deterministic slug of a required-document string, used as the
// DOCUMENT_REQUIREMENT evidence ID (doc:<slug>). requiredDocuments entries
// are stable static strings within a given ReviewProfile (lib/ai/review-
// profiles.ts) and are not currently duplicated within any single profile,
// so slugifying the full string (not the coverage-canonicalization
// base-label used by canonicalizeMissingDocs, which intentionally collapses
// parenthetical variants and would be more collision-prone here) gives a
// stable per-profile-unique key today. LIMITATION: this is a fallback
// derived from the requirement's own text, not a dedicated stable ID field —
// if a future profile ever introduced two requiredDocuments entries that
// slugify identically, their evidence IDs would collide. Revisit if/when
// requiredDocuments gains a real stable per-entry ID.
function slugifyRequirement(requirement: string): string {
  return requirement
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Human-readable label for a document, preferring the applicant-facing
// documentLabel (e.g. "Site plan showing property lines") when set over the
// raw uploaded fileName — a better name for a plan checker to read. Falls
// back to fileName when documentLabel is absent/empty. Used for
// DOCUMENT_EXCERPT labels only; the existing ARTIFACT evidence type
// deliberately keeps its own established label/value arrangement (fileName
// as label, documentLabel as value) unchanged above — no prior helper in
// this file implements the "prefer documentLabel, fall back to fileName"
// direction, so this is new, not a reuse of an existing one.
function artifactDisplayLabel(artifact: ArtifactMeta): string {
  return artifact.documentLabel && artifact.documentLabel.trim() ? artifact.documentLabel : artifact.fileName;
}

// The DOCX MIME type stored on Artifact.mimeType (and threaded through onto
// ArtifactMeta.mimeType) for a `.docx` upload — see lib/documents/ensure-
// artifact-extraction.ts's own DOCX_MIME_TYPE constant, which this
// deliberately duplicates rather than imports. Same rationale as that
// module's own BUCKET-duplication comment: ensure-artifact-extraction.ts is
// worker-only code (it pulls in the Supabase admin client and Prisma enum
// types), and reviewer.ts must stay loadable as plain, DB/Supabase-free
// logic (see the ExtractedPage type-only-import comment at the top of this
// file) — reusable by both the worker and the eval harness. This is the
// "smallest trustworthy signal" for distinguishing a page-addressable
// artifact (PDF, including OCR — extractPdfWithOcr() persists the same
// ExtractedPage[] shape with real page numbers) from a chunk-only one
// (DOCX, which has no real page numbers — see DOCX_PLACEHOLDER_PAGE_NUMBER
// in extract-docx.ts): mimeType is already present on ArtifactMeta, already
// reliably set from the real Artifact row by process-review-job.ts, and
// this commit does not need a new field to carry the same information a
// second way.
const DOCX_MIME_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

// ---------------------------------------------------------------------------
// DOCUMENT_EXCERPT evidence — Phase 2 evidence grounding, Commit 2.
//
// Deterministic global character budget for DOCUMENT_EXCERPT `value` text
// across ONE buildEvidenceCatalog() call. Applies only to excerpt text, not
// the rest of the catalog/prompt. 12,000 characters was chosen because: (1)
// at extract-pdf.ts's CHUNK_TARGET_CHARS (~800 chars/chunk), it covers
// roughly 15 chunks — several full pages of real plan-check text — per
// review, comfortably inside Claude's context window alongside the rest of
// the (typically well under 2,000-character) scope/artifact/requirement
// catalog; (2) nothing observed in this codebase's existing prompt/catalog
// size (see buildSystemPrompt()'s own measured ~5,000-char output) suggested
// a smaller number was needed to stay within any practical bound. No
// concrete measurement argued for a smaller budget, so the ticket's default
// is kept as-is.
const DOCUMENT_EXCERPT_CHAR_BUDGET = 12_000;

// Deterministically selects which cached extracted chunks become
// DOCUMENT_EXCERPT evidence for ONE buildEvidenceCatalog() call, under
// DOCUMENT_EXCERPT_CHAR_BUDGET.
//
// Selection order is stable and content-independent: (1) input.artifacts's
// own existing order, (2) each artifact's pages by pageNumber ascending, (3)
// each page's chunks by chunk index ascending. No embeddings, no vector
// search, no LLM-driven retrieval, no random sampling, no model-selected
// chunks — purely mechanical, so the same ReviewInput always produces the
// same excerpt set. This ordering, and the budget rule below, apply
// identically to PDF/OCR and DOCX artifacts — there is exactly one walk and
// one budget, never a per-source-type variant. For a DOCX artifact,
// extract-docx.ts always produces exactly one page (an internal
// storage-compatibility placeholder — see DOCX_PLACEHOLDER_PAGE_NUMBER
// there), so "sort pages, then sort chunks within a page" degenerates to
// "sort chunks" for DOCX, with no special-casing needed in the walk itself.
//
// Budget rule: only ever include WHOLE chunks. Chunks are accumulated in the
// order above until the next candidate chunk's text would exceed the
// remaining budget — at that point selection stops entirely (no further
// chunks, from any subsequent page or artifact, are considered), rather than
// skipping ahead to a smaller chunk that might still fit or truncating the
// chunk into a synthetic partial excerpt. This is the simplest deterministic
// rule that satisfies "never invent a partial excerpt to fill remaining
// budget space."
//
// Only artifacts with BOTH a real artifactId and cached extractedPages
// contribute excerpts — an artifact with extractedPages but no artifactId
// (should not occur given how process-review-job.ts threads these through
// together) is skipped rather than given an ID that omits artifact identity.
//
// ID/label format is the ONE thing that genuinely differs by source type,
// decided per-artifact by `artifact.mimeType === DOCX_MIME_TYPE`:
//   - PDF/OCR (page-addressable): id `excerpt:<artifactId>:p<pageNumber>:c
//     <chunkIndex>`, label `<label> · Page <pageNumber>` — BYTE-FOR-BYTE
//     unchanged from before this commit. `page.pageNumber` here is always a
//     genuine page number (extract-pdf.ts/extract-pdf-ocr.ts).
//   - DOCX (chunk-only, no real page numbers): id `excerpt:<artifactId>:c
//     <chunkIndex>` — no `:p<n>` segment at all — label `<label> · Excerpt
//     <chunkIndex + 1>` (1-based for display; chunk.index itself stays
//     0-based internally, matching the PDF chunk-index convention). "Excerpt"
//     rather than "Section" because extract-docx.ts's chunking (reused from
//     extract-pdf.ts's chunkPageText()) is a fixed ~800-char text window, not
//     a heading/structure-aware split — labeling it "Section" would imply
//     real structural boundaries the parser does not actually recover.
//     `page.pageNumber` is NEVER read for a DOCX artifact — only `chunk.index`
//     feeds the id/label — so extract-docx.ts's DOCX_PLACEHOLDER_PAGE_NUMBER
//     can never leak into a DOCUMENT_EXCERPT id or label as if it were a real
//     page number.
// The two forms are unambiguous by construction: a real Artifact.id is a
// Prisma cuid (lib/db.ts's default id generator), which is restricted to
// `[0-9a-z]` and contains no `:` — so `:p` can only ever appear in an ID as
// the deliberate page-locator segment this function itself writes, never as
// part of an artifactId. A parser can therefore always tell the two forms
// apart by checking for a `:p<digits>:c<digits>` vs. a bare `:c<digits>`
// suffix after the artifact id segment.
function buildDocumentExcerptItems(input: ReviewInput): EvidenceItem[] {
  const items: EvidenceItem[] = [];
  let budgetRemaining = DOCUMENT_EXCERPT_CHAR_BUDGET;

  for (const artifact of input.artifacts) {
    if (!artifact.artifactId || !artifact.extractedPages || artifact.extractedPages.length === 0) {
      continue;
    }

    const label = artifactDisplayLabel(artifact);
    const isDocx = artifact.mimeType === DOCX_MIME_TYPE;
    const sortedPages = [...artifact.extractedPages].sort((a, b) => a.pageNumber - b.pageNumber);

    for (const page of sortedPages) {
      const sortedChunks = [...page.chunks].sort((a, b) => a.index - b.index);

      for (const chunk of sortedChunks) {
        if (chunk.text.length > budgetRemaining) {
          // Next whole chunk doesn't fit — stop including further chunks
          // entirely (see rule above). Deliberately not `continue`: a later,
          // shorter chunk fitting in the leftover space would make selection
          // depend on chunk-size ordering rather than the fixed
          // artifact/page/chunk order, breaking determinism/predictability.
          return items;
        }

        items.push(
          isDocx
            ? {
                id: `excerpt:${artifact.artifactId}:c${chunk.index}`,
                type: "DOCUMENT_EXCERPT",
                label: `${label} · Excerpt ${chunk.index + 1}`,
                value: chunk.text,
              }
            : {
                id: `excerpt:${artifact.artifactId}:p${page.pageNumber}:c${chunk.index}`,
                type: "DOCUMENT_EXCERPT",
                label: `${label} · Page ${page.pageNumber}`,
                value: chunk.text,
              }
        );
        budgetRemaining -= chunk.text.length;
      }
    }
  }

  return items;
}

// JURISDICTION_RULE evidence — Commit 2 (jurisdiction/code-source
// grounding).
//
// Reuses the existing rule-pack selector/gate functions as-is — no
// duplicated applicability/status logic here. Production runtime callers
// (lib/jobs/process-review-job.ts) supply an already-composed
// input.jurisdictionRules directly, computed once via lib/rules/
// select-pack.ts's selectRulePacks() + lib/rules/reviewed-rules.ts's
// composeReviewedRules(); this catalog builder just maps whatever ordered
// rule list it's given onto JURISDICTION_RULE items. Every caller that omits
// jurisdictionRules (the eval harness) falls back to defaultJurisdictionRules()
// below, which calls that SAME selectRulePacks()/composeReviewedRules() pair
// itself (Commit 3) — so both paths ultimately share one selection/
// composition implementation. selectRulePacks() already returns an empty
// applied-pack set for an unsupported/ambiguous jurisdiction
// (isCaliforniaJurisdiction() is conservative by design — not broadened
// here) or an unsupported profile — this function then produces zero
// JURISDICTION_RULE items, exactly like any other "nothing applies" catalog
// family.
//
// Label carries the rule's title/section (model- and later UI-facing
// identity text); value carries the curated, already-source-reviewed
// content the model needs to apply the rule correctly (legal effect, rule
// statement, applicability, caveats, reviewer guidance) — verbatim from the
// checked-in JurisdictionRule fields, never rewritten or summarized here.
// sourceUrl/sourceName are carried on the item's own typed fields (not
// folded into value) specifically so a later resolved-evidence snapshot
// (see runReview() below / lib/reviews/persist-review.ts) preserves
// official-source identity separately from the model-facing prose, without
// ever asking the model to see, return, or reconstruct a URL — the model
// receives only the rule's stable id/title/section/statement text below,
// never sourceUrl itself.
//
// Commit 2 (multi-pack composition): this description describes the
// FALLBACK path only, used when the caller hasn't supplied an
// already-composed input.jurisdictionRules — see ReviewInput's own doc
// comment. Commit 3 (reader/eval provenance): this fallback now calls the
// SAME multi-pack selector/composer selectRulePacks()/composeReviewedRules()
// the runtime worker path (lib/jobs/process-review-job.ts) uses, instead of
// the old single-pack selectRulePack()/getReviewedRules() pair — the eval
// harness (the only real caller reaching this fallback) now exercises
// deterministic ordered position, the LOCAL USER_CONFIRMED gate, and global
// rule-id-uniqueness identically to production, with zero duplicated
// selection logic here. `localRegistry` is intentionally omitted (defaults
// to the real production RULE_PACKS inside selectRulePacks()) — this
// fallback must never make a test-only fixture pack reachable from a real
// ReviewInput.
function defaultJurisdictionRules(input: ReviewInput): JurisdictionRule[] {
  const applied = selectRulePacks({
    jurisdiction: input.jurisdiction,
    reviewProfileId: input.profile.id,
    resolvedJurisdictionId: input.resolvedJurisdictionId ?? null,
    resolutionStatus: input.resolutionStatus ?? "UNRESOLVED",
    applicabilityFacts: input.applicabilityFacts,
  });
  return composeReviewedRules(applied);
}

function buildJurisdictionRuleItems(input: ReviewInput): EvidenceItem[] {
  const rules = input.jurisdictionRules ?? defaultJurisdictionRules(input);

  return rules.map((rule) => ({
    id: rule.id,
    type: "JURISDICTION_RULE",
    label: `${rule.title} — ${rule.sourceSection}`,
    value: [
      `Legal effect: ${rule.legalEffect}`,
      `Rule: ${rule.ruleStatement}`,
      `Applicability: ${rule.applicability}`,
      `Caveats: ${rule.caveats}`,
      `Reviewer guidance: ${rule.reviewerGuidance}`,
    ].join("\n"),
    sourceUrl: rule.sourceUrl,
    sourceName: rule.sourceName,
  }));
}

// Builds the evidence catalog for ONE runReview() call, deterministically,
// from that call's ReviewInput alone — no persistence, no cross-call state,
// no memoization. The returned array (and any ID set derived from it) must
// never be reused across a different ReviewInput/call.
//
// Ordering is fixed and deterministic: scope facts (fixed field order) →
// artifacts (existing stable query order, as given in input.artifacts) →
// document requirements (profile.requiredDocuments's existing array order)
// → document excerpts (see buildDocumentExcerptItems()) → jurisdiction
// rules (see buildJurisdictionRuleItems() — appended last, in the pack's
// own checked-in order). Each newer family is appended after the previous
// ones, preserving every earlier family's relative order unchanged; this
// keeps the higher-level scope/artifact/requirement facts first without
// reordering anything that existed before this commit.
export function buildEvidenceCatalog(input: ReviewInput): EvidenceItem[] {
  const catalog: EvidenceItem[] = [];

  catalog.push({ id: "scope:title", type: "SCOPE_FACT", label: "Project title", value: input.title });
  catalog.push({ id: "scope:address", type: "SCOPE_FACT", label: "Project address", value: input.address });
  catalog.push({
    id: "scope:jurisdiction",
    type: "SCOPE_FACT",
    label: "Jurisdiction",
    value: input.jurisdiction,
  });
  catalog.push({
    id: "scope:permitType",
    type: "SCOPE_FACT",
    label: "Permit type",
    value: PERMIT_TYPE_LABELS[input.permitType],
  });
  catalog.push({
    id: "scope:projectType",
    type: "SCOPE_FACT",
    label: "Project type",
    value: PROJECT_TYPE_LABELS[input.projectType],
  });
  catalog.push({
    id: "scope:scopeOfWork",
    type: "SCOPE_FACT",
    label: "Scope of work",
    value: input.scopeOfWork,
  });
  if (input.reviewContext) {
    catalog.push({
      id: "scope:reviewContext",
      type: "SCOPE_FACT",
      label: "Additional context from applicant",
      value: input.reviewContext,
    });
  }

  input.artifacts.forEach((artifact, index) => {
    // Prefer the real DB-backed Artifact.id when the caller threaded it
    // through (production path — see process-review-job.ts). Fall back to a
    // positional index-based ID when artifactId is absent (e.g. the eval
    // harness's synthetic BenchmarkCase fixtures, which have no backing DB
    // row). Positional IDs are NOT stable across re-orderings of the
    // artifacts array — this fallback is a known, documented limitation, not
    // a durable identity.
    const id = artifact.artifactId ? `artifact:${artifact.artifactId}` : `artifact:${index}`;
    catalog.push({
      id,
      type: "ARTIFACT",
      label: artifact.fileName,
      value: artifact.documentLabel ?? undefined,
    });
  });

  const coverage = computeCoverage(input.profile.requiredDocuments, input.artifacts);
  const likelyCoveredLabels = new Set(coverage.likelyCovered.map((lc) => lc.docLabel));
  const coveredLabels = new Set(coverage.covered);
  for (const doc of input.profile.requiredDocuments) {
    const status = coveredLabels.has(doc)
      ? "confirmed attached"
      : likelyCoveredLabels.has(doc)
        ? "likely covered by attached bundle"
        : "not yet confirmed";
    catalog.push({
      id: `doc:${slugifyRequirement(doc)}`,
      type: "DOCUMENT_REQUIREMENT",
      label: doc,
      value: status,
    });
  }

  catalog.push(...buildDocumentExcerptItems(input));
  catalog.push(...buildJurisdictionRuleItems(input));

  return catalog;
}

function formatEvidenceCatalog(catalog: EvidenceItem[]): string {
  const lines = [
    `EVIDENCE CATALOG (cite these exact IDs in each issue's "evidenceRefs" — never invent an ID that is not listed here):`,
  ];
  for (const item of catalog) {
    const valueSuffix = item.value ? ` — ${item.value}` : "";
    lines.push(`  - ${item.id}: ${item.label}${valueSuffix}`);
  }
  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Validation sets
// ---------------------------------------------------------------------------

const VALID_VERDICTS = new Set<string>(["LIKELY_APPROVE", "CONDITIONAL", "LIKELY_REJECT"]);
const VALID_SEVERITIES = new Set<string>(["CRITICAL", "MAJOR", "MINOR"]);
const VALID_ACTION_TYPES = new Set<string>([
  "UPLOAD_DOCUMENT",
  "REVISE_DOCUMENT",
  "PROVIDE_INFORMATION",
  "RESOLVE_WITH_AHJ",
  "NO_ACTION",
]);

// ---------------------------------------------------------------------------
// Prompt builders
// ---------------------------------------------------------------------------

export function buildSystemPrompt(
  jurisdiction: string,
  permitType: PermitType,
  profile: ReviewProfile
): string {
  return `You are an experienced residential building plan checker working for the ${jurisdiction} permitting department.

Your job is to review a ${PERMIT_TYPE_LABELS[permitType]} permit application and identify every issue a real plan checker would raise before approving it. Be thorough, realistic, and specific to the jurisdiction and permit type. Do not hedge — give direct, technical feedback a contractor or homeowner would receive at the permit counter.

Cite applicable code sections when you are confident (e.g. "CBC Section 1030.2", "IRC R302.1"). Only cite codes you know. Use null for codeReference if unsure — do not fabricate references.

Respond with a single JSON object only. No markdown. No code fences. No commentary before or after the JSON object. Exactly this schema:

{
  "verdict": "LIKELY_APPROVE" | "CONDITIONAL" | "LIKELY_REJECT",
  "summary": "<1–3 sentence overall assessment>",
  "missingDocs": ["<document or item name>", ...],
  "issues": [
    {
      "severity": "CRITICAL" | "MAJOR" | "MINOR",
      "category": "<short label, e.g. Egress, Setback, Fire Separation>",
      "description": "<what the issue is and why it matters>",
      "codeReference": "<code section string or null>",
      "evidenceRefs": ["<evidence id from the EVIDENCE CATALOG>", ...],
      "remediation": {
        "actionType": "UPLOAD_DOCUMENT" | "REVISE_DOCUMENT" | "PROVIDE_INFORMATION" | "RESOLVE_WITH_AHJ" | "NO_ACTION",
        "action": "<concrete next step for this issue>",
        "target": "<exact DOCUMENT_REQUIREMENT value from the EVIDENCE CATALOG, or null>"
      } | null
    }
  ]
}

Evidence grounding (applies to every issue):
- Every issue must include "evidenceRefs": a non-empty array of IDs copied verbatim from the EVIDENCE CATALOG supplied in the user message.
- Only use IDs that appear in that catalog. Never invent, guess, or reuse an ID that is not listed there — including a page number, an excerpt, or any other evidence ID that merely looks plausible.
- Do not raise an issue that cannot be supported by at least one evidence catalog item.
- evidenceRefs are citations supporting the issue, not free-form reasoning text.
- DOCUMENT_EXCERPT catalog items contain text Counterparty extracted directly from an uploaded document — from a PDF or from another supported document type. A PDF excerpt's id/label may include a real page number; other document types (e.g. DOCX) have no true page numbers and are identified by excerpt/chunk locators instead — never invent a page number for a document type that does not have one. When a finding depends on what an uploaded document actually contains, cite the relevant DOCUMENT_EXCERPT id(s) — do not infer a document's contents from an ARTIFACT item alone (a filename or label describes what a document is, not what it says).
- If the supplied DOCUMENT_EXCERPT text does not support a claim, do not make the claim. For a document that is missing entirely, keep using DOCUMENT_REQUIREMENT evidence — never cite or imply an excerpt for a document that was not attached.
- JURISDICTION_RULE catalog items are server-supplied, human-reviewed jurisdiction/source rules — they are not model-authored text and not the same thing as codeReference. Cite a JURISDICTION_RULE id only when it is present in the EVIDENCE CATALOG supplied for this call. Never invent a rule id. Never invent, complete, or repeat from memory a source URL, statute citation, or official-source name — the catalog entry is the only trustworthy source, it does not include a URL for you to cite, and turning your own memory of a statute into a citation does not make it verified evidence. If a regulatory or code claim is not supported by an applicable JURISDICTION_RULE actually supplied for this call, do not present that claim as source-verified — you may still note an unverified reference via codeReference under its existing meaning, but it must not be treated as grounded evidence.
- Each JURISDICTION_RULE entry states a "Legal effect" that controls how it may be used:
  - PROJECT_REQUIREMENT: may support a direct project deficiency once the rule's applicability is established by the supplied facts.
  - AGENCY_LIMIT: a ceiling on what the local agency may require — the design itself is never a deficiency merely for meeting or exceeding this rule's threshold. Only raise a finding when the submission establishes the agency is imposing, or the project is otherwise subject to, a conflicting local requirement stricter than this limit.
  - APPLICANT_ENTITLEMENT: an allowance or protection available to the applicant once applicability is established — do not present the protected allowance itself as a project deficiency. Only raise a finding when the submission establishes the applicant is entitled to the allowance and a stated requirement conflicts with or denies it.
  - PROCEDURAL_PROTECTION: may support a procedural or process finding only, never a substantive design deficiency.
  In every case, only raise a JURISDICTION_RULE-grounded finding when the rule's applicability conditions are actually established by the supplied facts — do not assume attached/detached status, transit proximity, multistory/multifamily context, or a conflicting local requirement that is not stated. The pilot rule set is intentionally incomplete: raising document-completeness, missing-document, or scope/document observations without a JURISDICTION_RULE citation remains fully valid.

Remediation guidance (applies to every issue):
- Each issue's "remediation" field answers one question: what should the applicant/reviewer do next about THIS issue? It must be concrete, issue-specific, and concise, and it must be supported by the issue's own facts and evidenceRefs — never a generic restatement of the issue description, and never a guarantee of an approval outcome.
- Use "remediation": null only for a genuinely informational issue where no applicant correction is actually required. Do not use null merely to avoid recommending a step for an ordinary deficiency.
- "actionType" must be exactly one of the five values below — never invent a new action type:
  - UPLOAD_DOCUMENT: the next step is submitting a specifically required document that is currently missing. "action" states what to submit. "target" must be the exact DOCUMENT_REQUIREMENT value from the EVIDENCE CATALOG, copied verbatim, when one applies — never invent, abbreviate, or paraphrase a document name for "target"; use null for "target" if no exact catalog value applies.
  - REVISE_DOCUMENT: an already-submitted document needs substantive correction or added information. Use this only when a document was actually submitted — not merely because a required document is absent (use UPLOAD_DOCUMENT for that).
  - PROVIDE_INFORMATION: the applicant needs to clarify or supply a fact or supporting information, not necessarily a revision to a submitted document.
  - RESOLVE_WITH_AHJ: the issue is administrative or jurisdictional and should be resolved with the authority having jurisdiction (AHJ) rather than by automatically changing the design.
  - NO_ACTION: use only for a genuinely informational issue where no applicant correction is actually required.
- For an issue grounded in an AGENCY_LIMIT or APPLICANT_ENTITLEMENT JURISDICTION_RULE, do not automatically instruct the applicant to revise the project to satisfy a stricter local threshold or to give up the protected entitlement — when the problem is a stated local requirement conflicting with the supplied rule, prefer RESOLVE_WITH_AHJ when the facts support it. A PROJECT_REQUIREMENT rule may still support a REVISE_DOCUMENT or UPLOAD_DOCUMENT remediation once applicability is established. A PROCEDURAL_PROTECTION rule should produce process-oriented remediation (e.g. RESOLVE_WITH_AHJ or PROVIDE_INFORMATION), not a design-change instruction.
- Keep remediation wording conservative — never state or imply a guaranteed legal outcome (e.g. that a requirement "cannot be enforced" or that the agency "must" do something). Prefer language such as "confirm with the AHJ," "request clarification from the AHJ," or "resolve the cited requirement with the AHJ" over an unsupported command or a categorical legal conclusion.

Severity definitions:
- CRITICAL: causes automatic rejection; must be resolved before any approval
- MAJOR: requires revision or clarification letter; likely to delay approval
- MINOR: informational; may require acknowledgment but unlikely to block

Severity calibration for uncertainty and missing documents:
- If a required document is confirmed attached but you cannot verify whether its contents are sufficient (you only have the document's label, filename, type, and size — never its contents), do not treat that unverifiable uncertainty alone as a MAJOR or CRITICAL issue. You may raise it as a MINOR issue, describing what should be confirmed against the actual document at review, but it may never be escalated above MINOR on the basis of this uncertainty alone — unless a specific fact already stated in the scope of work, title, address, jurisdiction, or artifact list, not merely the general topic being relevant, establishes that the requirement is actually unmet, in which case raise it as an issue at the severity the established deficiency warrants.
- If a required document is genuinely absent (already listed in missingDocs), classify the underlying compliance concern it would otherwise resolve as MAJOR, not CRITICAL, unless the scope of work independently establishes a specific code violation on facts already known. A missing document is ordinarily correctable through the normal revision/resubmission process, not grounds for automatic rejection by itself.
- Do not raise an issue as MAJOR or CRITICAL merely because you have identified an additional code requirement that could apply and cannot confirm compliance with it from the metadata provided — nearly any project has more code sections that could be checked, and noticing one is not the same as establishing it is violated. If your reasoning takes the form "if [a condition not stated in the input] is true, then [code requirement] is violated," the condition is unconfirmed, not established: you may note it as a MINOR issue, but it must never be MAJOR or CRITICAL on that basis alone. This limit applies no matter how the requirement is phrased — including a declarative instruction such as "the plan checker must verify X" or "X must be confirmed" — if the condition X is not itself stated as true somewhere in the input, rephrasing an unconfirmed "if" as a confident-sounding "must verify" instruction does not establish it; the item is still capped at MINOR. Reserve MAJOR or CRITICAL for requirements you can tie to a fact actually present in the scope of work, title, address, jurisdiction, or artifact list.

Verdict logic (apply strictly):
- LIKELY_APPROVE: no CRITICAL or MAJOR issues
- CONDITIONAL: one or more MAJOR issues, no CRITICAL
- LIKELY_REJECT: one or more CRITICAL issues

REVIEW PROFILE: ${profile.displayName}
Focus areas: ${profile.focusAreas.join(" · ")}
${profile.reviewerGuidance}

When populating missingDocs:
- Do NOT list a document as missing if it appears under "Confirmed attached" in the submission context.
- Do NOT list a document as missing if it appears under "Likely covered by attached bundle" — treat it as likely present. If its sufficiency or completeness is uncertain, raise it as an issue instead of a missing document.
- If a confirmed document appears insufficient or incomplete, raise it as an issue with appropriate severity instead.
- Limit missingDocs to documents under "Not yet confirmed" that are genuinely required for this permit type.
- When listing a missing document that corresponds to an item in the "Not yet confirmed" list, use that item's exact wording verbatim. Do not rephrase, abbreviate, or expand it. This ensures consistent tracking across review revisions.`;
}

// Exported for testability only (see buildSystemPrompt for the same v6/v7-era
// precedent) — production code only reaches this via runReview() below.
export function buildUserMessage(input: ReviewInput): string {
  const lines = [
    `PROJECT: ${input.title}`,
    `ADDRESS: ${input.address}`,
    `JURISDICTION: ${input.jurisdiction}`,
    `PERMIT TYPE: ${PERMIT_TYPE_LABELS[input.permitType]}`,
    `PROJECT TYPE: ${PROJECT_TYPE_LABELS[input.projectType]}`,
    ``,
    `SCOPE OF WORK:`,
    input.scopeOfWork,
  ];

  if (input.reviewContext) {
    lines.push(``, `ADDITIONAL CONTEXT FROM APPLICANT:`, input.reviewContext);
  }

  const coverage = computeCoverage(input.profile.requiredDocuments, input.artifacts);

  lines.push(``, `DOCUMENT COVERAGE:`);

  lines.push(``, `Confirmed attached (do NOT list in missingDocs):`);
  if (coverage.covered.length === 0) {
    lines.push(`  None`);
  } else {
    for (const doc of coverage.covered) {
      const files = input.artifacts
        .filter((a) => a.documentLabel === doc)
        .map((a) => a.fileName)
        .join(", ");
      lines.push(`  - ${doc} → ${files}`);
    }
  }

  if (coverage.likelyCovered.length > 0) {
    lines.push(
      ``,
      `Likely covered by attached bundle (not individually confirmed — do NOT list in missingDocs; raise as an issue if sufficiency is uncertain):`
    );
    for (const lc of coverage.likelyCovered) {
      lines.push(`  - ${lc.docLabel} → implied by ${lc.impliedBy.join(", ")}`);
    }
  }

  lines.push(``, `Not yet confirmed (flag in missingDocs if required for this permit type):`);
  if (coverage.uncovered.length === 0) {
    lines.push(`  None`);
  } else {
    for (const doc of coverage.uncovered) {
      lines.push(`  - ${doc}`);
    }
  }

  if (coverage.unlabeled.length > 0) {
    lines.push(``, `Unlabeled uploads (document type not confirmed by user):`);
    for (const a of coverage.unlabeled) {
      lines.push(`  - ${a.fileName} (${a.mimeType}, ${formatBytes(a.sizeBytes)})`);
    }
  }

  lines.push(``, formatEvidenceCatalog(buildEvidenceCatalog(input)));

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Parse and validate
// ---------------------------------------------------------------------------

// Validates and normalizes one issue's raw `evidenceRefs` field against the
// exact evidence-ID set built for THIS call. Unlike the surrounding lenient
// field filtering (category/description/codeReference), this is strict by
// deliberate owner decision: any of the following fails the ENTIRE review
// (throws, propagating out of validateAndNormalize — same mechanism as the
// invalid-verdict/missing-summary checks above), rather than silently
// dropping just this one issue:
//   - evidenceRefs is missing, not an array, or contains a non-string entry
//   - evidenceRefs is empty
//   - any ref (after dedup) is not in validEvidenceIds for this call —
//     including a mix of valid and invalid refs on the same issue; a single
//     hallucinated ref disqualifies the whole issue/review, it is never
//     silently dropped while keeping the valid refs
//   - dedup leaves zero refs (only possible if the array was non-empty but
//     somehow reduces to nothing, kept as a defensive belt-and-suspenders
//     check)
// The only leniency permitted here is deduplication of exact-duplicate refs
// on the same issue, which does not affect validity.
function validateEvidenceRefs(raw: unknown, validEvidenceIds: ReadonlySet<string>): string[] {
  if (!Array.isArray(raw)) {
    throw new Error("Review parsing failed: issue evidenceRefs is missing or not an array");
  }

  if (raw.length === 0) {
    throw new Error("Review parsing failed: issue evidenceRefs is empty");
  }

  if (!raw.every((ref): ref is string => typeof ref === "string")) {
    throw new Error("Review parsing failed: issue evidenceRefs contains a non-string entry");
  }

  const deduped = [...new Set(raw as string[])];

  const invalidRefs = deduped.filter((id) => !validEvidenceIds.has(id));
  if (invalidRefs.length > 0) {
    throw new Error(
      `Review parsing failed: issue evidenceRefs contains unknown evidence id(s): ${invalidRefs.join(", ")}`
    );
  }

  if (deduped.length === 0) {
    throw new Error("Review parsing failed: issue evidenceRefs is empty after normalization");
  }

  return deduped;
}

// Validates and normalizes one issue's raw `remediation` field. Unlike
// validateEvidenceRefs() above — which throws the ENTIRE review on a single
// hallucinated evidence ref — a structurally invalid remediation object
// degrades to a safe default (`null`) instead. This deliberately matches the
// established coercion pattern this file already applies to other
// non-evidence issue fields (category falls back to "General", codeReference
// falls back to null — see the .map() in validateAndNormalize() below), per
// explicit PM decision for this commit: remediation is purely additive
// guidance, so losing it for one malformed issue is the conservative
// outcome, never a reason to fail the whole review.
//
// `validDocumentTargets` is the exact set of documents CURRENTLY MISSING for
// THIS call's submission — computeCoverage(input.profile.requiredDocuments,
// input.artifacts).uncovered (lib/ai/document-coverage.ts), the SAME
// deterministic computation already used to mark a DOCUMENT_REQUIREMENT
// catalog entry "not yet confirmed" in buildEvidenceCatalog() and to build
// the "Not yet confirmed" section of the user message — reused as-is, not a
// second definition of "missing". This is deliberately narrower than
// input.profile.requiredDocuments (the full canonical requirement set for
// the profile, which also includes documents already covered/likelyCovered
// for this specific submission): a document that is a real profile
// requirement but already satisfied is not a valid UPLOAD_DOCUMENT target,
// since there is nothing left to upload for it. Enforced ONLY for actionType
// "UPLOAD_DOCUMENT": a non-null `target` that does not exactly match a value
// in this set is coerced to undefined (no fuzzy matching) — the
// remediation's actionType/action are preserved, this is a coercion of one
// field, never a review-failing throw. No equivalent hard check exists yet
// for the other four action types (explicitly deferred — see
// REVISE_DOCUMENT/RESOLVE_WITH_AHJ/PROVIDE_INFORMATION evidence-type
// enforcement, not implemented in this commit).
function validateRemediation(
  raw: unknown,
  validDocumentTargets: ReadonlySet<string>
): IssueRemediation | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object") return null;

  const r = raw as Record<string, unknown>;

  if (!VALID_ACTION_TYPES.has(r.actionType as string)) return null;
  const actionType = r.actionType as RemediationActionType;

  const action = typeof r.action === "string" ? r.action.trim() : "";
  if (!action) return null;

  let target = typeof r.target === "string" && r.target.trim() ? r.target.trim() : undefined;

  if (actionType === "UPLOAD_DOCUMENT" && target && !validDocumentTargets.has(target)) {
    target = undefined;
  }

  return target ? { actionType, action, target } : { actionType, action };
}

// Exported for testability only (see buildSystemPrompt for the same v6/v7-era
// precedent) — production code only reaches this via runReview() below.
//
// `validEvidenceIds` must be the ID set of the EvidenceItem catalog built for
// THIS specific ReviewInput/call (see buildEvidenceCatalog() in runReview()
// below) — never a cached, global, or cross-call set. Passing a stale or
// foreign set would let a hallucinated-but-plausible-looking ID validate
// against the wrong submission's evidence.
//
// `validDocumentTargets` is likewise scoped to THIS call — the currently-
// missing-document set, see validateRemediation() above — and defaults to an
// empty set so pre-existing call sites/tests that predate remediation's
// UPLOAD_DOCUMENT target check keep compiling and behaving the same way (any
// target simply coerces to undefined, since nothing validates against an
// empty set).
export function validateAndNormalize(
  raw: unknown,
  validEvidenceIds: ReadonlySet<string>,
  validDocumentTargets: ReadonlySet<string> = new Set()
): ReviewResult {
  if (!raw || typeof raw !== "object") {
    throw new Error("Review parsing failed: response is not an object");
  }

  const r = raw as Record<string, unknown>;

  if (!VALID_VERDICTS.has(r.verdict as string)) {
    throw new Error(`Review parsing failed: invalid verdict "${r.verdict}"`);
  }

  if (typeof r.summary !== "string" || !r.summary) {
    throw new Error("Review parsing failed: missing or empty summary");
  }

  const missingDocs = Array.isArray(r.missingDocs)
    ? r.missingDocs.filter((d): d is string => typeof d === "string")
    : [];

  const issues: ParsedIssue[] = Array.isArray(r.issues)
    ? r.issues
        .filter((i): i is Record<string, unknown> => !!i && typeof i === "object")
        .filter((i) => VALID_SEVERITIES.has(i.severity as string))
        .map((i) => ({
          severity: i.severity as IssueSeverity,
          category: typeof i.category === "string" && i.category ? i.category : "General",
          description: typeof i.description === "string" ? i.description : "",
          codeReference:
            typeof i.codeReference === "string" &&
            i.codeReference &&
            i.codeReference !== "null"
              ? i.codeReference
              : null,
          evidenceRefs: validateEvidenceRefs(i.evidenceRefs, validEvidenceIds),
          remediation: validateRemediation(i.remediation, validDocumentTargets),
        }))
    : [];

  return {
    verdict: r.verdict as ReviewVerdict,
    summary: r.summary,
    missingDocs,
    issues,
    rawPayload: raw as object,
  };
}

// ---------------------------------------------------------------------------
// Mock mode
// ---------------------------------------------------------------------------

export const MOCK_REVIEWER = process.env.MOCK_REVIEWER === "true";

// NOTE on evidenceRefs below: MOCK_RESULT is returned directly by runReview()
// when MOCK_REVIEWER is enabled, BEFORE validateAndNormalize() (and its
// evidence-grounding checks) ever runs — see the MOCK_REVIEWER branch in
// runReview(). These evidenceRefs values are illustrative placeholders only;
// they are never checked against a real per-call evidence catalog, and mock
// mode must not be mistaken for exercising the grounding contract.
const MOCK_RESULT: ReviewResult = {
  verdict: "LIKELY_REJECT",
  summary:
    "This application has critical deficiencies that will prevent approval in its current form. Several required documents are missing and the scope description lacks the technical detail needed for plan check.",
  missingDocs: [
    "Site plan drawn to scale showing property lines, setbacks, and structure footprint",
    "Floor plan with dimensions, room labels, and door/window schedule",
  ],
  issues: [
    {
      severity: "CRITICAL",
      category: "Setback Compliance",
      description:
        "The scope does not confirm compliance with required side and rear yard setbacks. Without a dimensioned site plan, the department cannot verify the structure meets zoning minimums.",
      codeReference: "CBC Section 1.8.1",
      evidenceRefs: ["scope:scopeOfWork"],
      remediation: null,
    },
    {
      severity: "MAJOR",
      category: "Structural Documentation",
      description:
        "No structural calculations or engineer's stamp provided. Any work affecting load-bearing elements requires wet-stamped drawings from a licensed structural engineer.",
      codeReference: "CBC Section 106.1.3",
      evidenceRefs: ["scope:scopeOfWork"],
      remediation: null,
    },
    {
      severity: "MINOR",
      category: "Energy Compliance",
      description:
        "Title 24 energy compliance forms are not referenced. If the scope includes changes to the building envelope, a CF1R and CF2R must be submitted.",
      codeReference: "Title 24 Part 6",
      evidenceRefs: ["scope:scopeOfWork"],
      remediation: null,
    },
  ],
  rawPayload: { mock: true, note: "MOCK_REVIEWER=true — Anthropic was not called" },
};

// ---------------------------------------------------------------------------
// Strip markdown code fence if the model wraps its response anyway
// ---------------------------------------------------------------------------

function stripFence(text: string): string {
  const fenced = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return fenced ? fenced[1] : text.trim();
}

// ---------------------------------------------------------------------------
// Parse-failure diagnostics (observability only — never used to change
// control flow, only captured and surfaced on the thrown error)
// ---------------------------------------------------------------------------

// 1800 chars is long enough to usually reach the end of a truncated payload
// (where structurally-broken JSON typically breaks — mid-string, mid-object,
// or mid-array) while still bounding the error so it never carries a full
// multi-thousand-character raw model response into logs.
const MALFORMED_PREVIEW_MAX_CHARS = 1800;

export type ReviewParseErrorDiagnostics = {
  // Anthropic's reported stop reason for the completion (e.g. "end_turn",
  // "max_tokens", "stop_sequence"). "max_tokens" is a strong signal of
  // truncation.
  stopReason: string | null;
  // Length, in characters, of the raw response text after fence-stripping
  // (i.e. the exact string JSON.parse was attempted on).
  charLength: number;
  // response.usage?.output_tokens, if the SDK response included usage info.
  outputTokens: number | null;
  // Bounded preview of the raw (post-fence-stripping) response text, capped
  // at MALFORMED_PREVIEW_MAX_CHARS.
  preview: string;
  // True when `preview` is a truncated prefix of a longer raw response;
  // false when `preview` is the complete raw response verbatim.
  previewTruncated: boolean;
};

export class ReviewParseError extends Error {
  diagnostics: ReviewParseErrorDiagnostics;

  constructor(message: string, diagnostics: ReviewParseErrorDiagnostics) {
    super(message);
    this.name = "ReviewParseError";
    this.diagnostics = diagnostics;
  }
}

// ---------------------------------------------------------------------------
// Main export
// ---------------------------------------------------------------------------

export async function runReview(input: ReviewInput): Promise<ReviewResult> {
  if (MOCK_REVIEWER) {
    console.log("[reviewer] mock mode enabled — skipping Anthropic call");
    console.log("[reviewer] mock result: verdict=%s issues=%d", MOCK_RESULT.verdict, MOCK_RESULT.issues.length);
    return MOCK_RESULT;
  }

  console.log("[reviewer] real mode — calling Anthropic, model:", REVIEW_MODEL);
  // No retries inside the SDK: every send goes through the job's own retry,
  // which checks first that the workspace isn't being deleted.
  const client = new Anthropic({ maxRetries: 0 });

  const response = await client.messages.create({
    model: REVIEW_MODEL,
    max_tokens: 4096,
    temperature: 0,
    system: buildSystemPrompt(input.jurisdiction, input.permitType, input.profile),
    messages: [{ role: "user", content: buildUserMessage(input) }],
  });

  const block = response.content[0];
  if (!block || block.type !== "text") {
    throw new Error("Review parsing failed: unexpected content block type");
  }

  const rawText = stripFence(block.text);
  const stopReason = response.stop_reason;
  const charLength = rawText.length;
  const outputTokens = response.usage?.output_tokens ?? null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    const previewTruncated = rawText.length > MALFORMED_PREVIEW_MAX_CHARS;
    const preview = previewTruncated ? rawText.slice(0, MALFORMED_PREVIEW_MAX_CHARS) : rawText;
    throw new ReviewParseError(
      `Review parsing failed: invalid JSON — stopReason=${stopReason ?? "unknown"} charLength=${charLength} outputTokens=${
        outputTokens ?? "unknown"
      } previewTruncated=${previewTruncated}`,
      { stopReason, charLength, outputTokens, preview, previewTruncated }
    );
  }

  console.log("[reviewer] Anthropic response parsed successfully");
  // Built fresh from THIS call's input — never cached/reused across calls —
  // so a hallucinated-but-plausible ID from a different submission can never
  // validate here. See buildEvidenceCatalog()/validateAndNormalize() above.
  const evidenceCatalog = buildEvidenceCatalog(input);
  const validEvidenceIds = new Set(evidenceCatalog.map((item) => item.id));
  // The exact set of documents CURRENTLY MISSING for this call's
  // submission — see validateRemediation()'s doc comment above. Reuses the
  // same computeCoverage() call buildEvidenceCatalog()/buildUserMessage()
  // already make for this input; not a second definition of "missing".
  const validDocumentTargets = new Set(
    computeCoverage(input.profile.requiredDocuments, input.artifacts).uncovered
  );
  const result = validateAndNormalize(parsed, validEvidenceIds, validDocumentTargets);

  // Resolve each issue's validated evidenceRefs to the actual EvidenceItem
  // objects, by looking them up against the SAME in-memory evidenceCatalog
  // built above for this call — never a catalog rebuilt later from current
  // DB state, and never free-form text from the model. Every ref is
  // guaranteed present in evidenceById once validateAndNormalize() returns
  // without throwing; the lookup still tolerates a miss defensively (skips
  // rather than crashes) since this is display/persistence data, not a
  // correctness-critical control path. Ordering follows evidenceRefs order.
  const evidenceById = new Map(evidenceCatalog.map((item) => [item.id, item] as const));
  const issuesWithEvidence: ParsedIssue[] = result.issues.map((issue) => ({
    ...issue,
    evidence: issue.evidenceRefs
      .map((ref) => evidenceById.get(ref))
      .filter((item): item is EvidenceItem => item !== undefined),
  }));

  return {
    ...result,
    issues: issuesWithEvidence,
    missingDocs: canonicalizeMissingDocs(result.missingDocs, input.profile.requiredDocuments),
  };
}
