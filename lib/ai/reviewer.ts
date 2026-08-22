import Anthropic from "@anthropic-ai/sdk";
import type { IssueSeverity, PermitType, ProjectType, ReviewVerdict } from "@prisma/client";
import type { ReviewProfile } from "./review-profiles";
import { computeCoverage, canonicalizeMissingDocs } from "./document-coverage";

// ---------------------------------------------------------------------------
// Provenance constants — bump PROMPT_VERSION whenever the prompt changes
// ---------------------------------------------------------------------------

export const REVIEW_MODEL = process.env.REVIEW_MODEL ?? "claude-sonnet-4-6";
export const PROMPT_VERSION = "v7r";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export type ArtifactMeta = {
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  documentLabel?: string | null;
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
};

export type ParsedIssue = {
  severity: IssueSeverity;
  category: string;
  description: string;
  codeReference: string | null;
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
  profile: ReviewProfile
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

// ---------------------------------------------------------------------------
// Validation sets
// ---------------------------------------------------------------------------

const VALID_VERDICTS = new Set<string>(["LIKELY_APPROVE", "CONDITIONAL", "LIKELY_REJECT"]);
const VALID_SEVERITIES = new Set<string>(["CRITICAL", "MAJOR", "MINOR"]);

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
      "codeReference": "<code section string or null>"
    }
  ]
}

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

  return lines.join("\n");
}

// ---------------------------------------------------------------------------
// Parse and validate
// ---------------------------------------------------------------------------

// Exported for testability only (see buildSystemPrompt for the same v6/v7-era
// precedent) — production code only reaches this via runReview() below.
export function validateAndNormalize(raw: unknown): ReviewResult {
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
    },
    {
      severity: "MAJOR",
      category: "Structural Documentation",
      description:
        "No structural calculations or engineer's stamp provided. Any work affecting load-bearing elements requires wet-stamped drawings from a licensed structural engineer.",
      codeReference: "CBC Section 106.1.3",
    },
    {
      severity: "MINOR",
      category: "Energy Compliance",
      description:
        "Title 24 energy compliance forms are not referenced. If the scope includes changes to the building envelope, a CF1R and CF2R must be submitted.",
      codeReference: "Title 24 Part 6",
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
  const client = new Anthropic();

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
  const result = validateAndNormalize(parsed);
  return {
    ...result,
    missingDocs: canonicalizeMissingDocs(result.missingDocs, input.profile.requiredDocuments),
  };
}
