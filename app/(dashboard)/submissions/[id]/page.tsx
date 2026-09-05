import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { getWorkspaceId } from "@/lib/workspace";
import { db } from "@/lib/db";
import { requestReview } from "@/lib/actions/review";
import { uploadArtifact, deleteArtifact, labelArtifact } from "@/lib/actions/artifact";
import { confirmJurisdiction } from "@/lib/actions/jurisdiction";
import { buttonVariants } from "@/lib/button-variants";
import { UploadButton } from "./_components/upload-button";
import { ConfirmAuthorityButton } from "./_components/confirm-authority-button";
import { LabelSelect } from "./_components/label-select";
import { DeleteButton } from "../_components/delete-button";
import { DuplicateButton } from "../_components/duplicate-button";
import { SaveTemplateButton } from "./_components/save-template-button";
import { RequestReviewButton } from "./_components/request-review-button";
import { ReviewJobStatusView } from "./_components/review-job-status";
import { selectProfile } from "@/lib/ai/review-profiles";
import { computeCoverage } from "@/lib/ai/document-coverage";
import { computeDelta } from "@/lib/ai/review-delta";
import { parseEvidenceItems, formatEvidenceForDisplay, hasJurisdictionRuleEvidence } from "@/lib/reviews/format-evidence";
import { formatCodeReferenceLabel } from "@/lib/reviews/format-code-reference";
import { parseRemediation, formatRemediationForDisplay, REMEDIATION_HEADING } from "@/lib/reviews/format-remediation";
import { formatReviewProfileLabel, formatRulePacksLabel } from "@/lib/reviews/format-review-provenance";
import {
  formatJurisdictionDisplay,
  formatResolutionSourceLabel,
  getJurisdictionSourceLink,
} from "@/lib/submissions/jurisdiction-display";
import { getCoastalZoneStatus } from "@/lib/geo/applicability-facts";
import type { CoastalZoneStatus } from "@/lib/geo/applicability-facts";
import type {
  PermitType,
  ProjectType,
  SubmissionStatus,
  ReviewVerdict,
  IssueSeverity,
  ResolutionStatus,
} from "@prisma/client";

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

async function getSubmission(id: string, workspaceId: string) {
  return db.submission.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      title: true,
      address: true,
      jurisdiction: true,
      permitType: true,
      projectType: true,
      scopeOfWork: true,
      reviewContext: true,
      status: true,
      resolvedJurisdictionId: true,
      resolutionStatus: true,
      resolutionSource: true,
      createdAt: true,
      updatedAt: true,
      // Server-controlled geographic applicability facts (Commit 3 —
      // Coastal Zone gating closeout) — absence of a "coastal-zone" row is
      // the trusted UNKNOWN signal, never fabricated (see
      // lib/geo/applicability-facts.ts's getCoastalZoneStatus()).
      applicabilityFacts: {
        select: { factKey: true, factValue: true, source: true },
      },
      artifacts: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          fileName: true,
          mimeType: true,
          sizeBytes: true,
          storagePath: true,
          documentLabel: true,
          createdAt: true,
        },
      },
      reviews: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          revisionNumber: true,
          verdict: true,
          summary: true,
          missingDocs: true,
          snapshotArtifacts: true,
          modelVersion: true,
          promptVersion: true,
          reviewProfileId: true,
          reviewProfileVersion: true,
          createdAt: true,
          // Authoritative multi-pack provenance (multi-pack provenance
          // milestone) — ordered explicitly by `position` at the query
          // level, never relying on relation insertion order. See
          // lib/reviews/format-review-provenance.ts's formatRulePacksLabel()
          // for how this drives the "Rule packs" metadata line below; the
          // legacy singular rulePackId/rulePackVersion mirror is
          // deliberately NOT read here.
          rulePacks: {
            orderBy: { position: "asc" },
            select: { rulePackId: true, rulePackVersion: true, position: true },
          },
          issues: {
            orderBy: { severity: "asc" },
            select: {
              id: true,
              severity: true,
              category: true,
              description: true,
              codeReference: true,
              evidence: true,
              remediationActionType: true,
              remediationAction: true,
              remediationTarget: true,
            },
          },
        },
      },
      reviewJobs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, status: true },
      },
    },
  });
}

// Reduces the latest ReviewJob (if any) down to what the page cares about:
// the active job's id + status, or null when there is no job at all or the
// latest one is already in a terminal state (SUCCEEDED/FAILED/DEAD_LETTER).
// This is a plain, static reduction on server-rendered data — it does not
// poll. When non-null, the page mounts the client-side polling component
// (ReviewJobStatusView) for that specific job; otherwise nothing polls.
function getActiveReviewJob(
  reviewJobs: { id: string; status: string }[]
): { id: string; status: "QUEUED" | "RUNNING" } | null {
  const latest = reviewJobs[0];
  if (latest?.status === "QUEUED" || latest?.status === "RUNNING") {
    return { id: latest.id, status: latest.status };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PERMIT_TYPE_LABELS: Record<PermitType, string> = {
  BUILDING: "Building",
  ELECTRICAL: "Electrical",
  PLUMBING: "Plumbing",
  MECHANICAL: "Mechanical (HVAC)",
  ZONING: "Zoning / Land Use",
  GRADING: "Grading / Drainage",
};

const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  REMODEL: "Kitchen or Bath Remodel",
  ADDITION: "Room Addition",
  ADU: "ADU",
  NEW_CONSTRUCTION: "New Construction",
  DECK_PATIO: "Deck or Patio",
  FENCE_WALL: "Fence or Retaining Wall",
  POOL: "Pool or Spa",
  DEMOLITION: "Demolition",
  OTHER: "Other",
};

const STATUS_STYLES: Record<SubmissionStatus, string> = {
  DRAFT: "bg-zinc-100 text-zinc-600",
  REVIEWED: "bg-green-50 text-green-700",
  NEEDS_REVISION: "bg-amber-50 text-amber-700",
};

const STATUS_LABELS: Record<SubmissionStatus, string> = {
  DRAFT: "Draft",
  REVIEWED: "Reviewed",
  NEEDS_REVISION: "Needs Revision",
};

const VERDICT_STYLES: Record<ReviewVerdict, string> = {
  LIKELY_APPROVE: "bg-green-50 text-green-700",
  CONDITIONAL: "bg-amber-50 text-amber-700",
  LIKELY_REJECT: "bg-red-50 text-red-700",
};

const VERDICT_BORDER: Record<ReviewVerdict, string> = {
  LIKELY_APPROVE: "border-l-green-300",
  CONDITIONAL: "border-l-amber-300",
  LIKELY_REJECT: "border-l-red-300",
};

const VERDICT_LABELS: Record<ReviewVerdict, string> = {
  LIKELY_APPROVE: "Likely Approve",
  CONDITIONAL: "Conditional",
  LIKELY_REJECT: "Likely Reject",
};

const SEVERITY_STYLES: Record<IssueSeverity, string> = {
  CRITICAL: "bg-red-50 text-red-700",
  MAJOR: "bg-amber-50 text-amber-700",
  MINOR: "bg-zinc-100 text-zinc-600",
};

// Plain text only (no color-only signal) — a conservative screening
// classification, never "Verified"/"Officially determined"/"Not coastal"/a
// permit-required-or-not claim. UNKNOWN renders explicitly rather than being
// omitted, so the fail-closed state (no fact row persisted) is visible
// rather than silently read as "outside."
const COASTAL_ZONE_STATUS_LABELS: Record<CoastalZoneStatus, string> = {
  INSIDE: "Coastal Zone: Inside",
  OUTSIDE: "Coastal Zone: Outside",
  UNKNOWN: "Coastal Zone: Unknown",
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDate(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

function parseSnapshotArtifact(
  s: string
): { fileName: string; mimeType: string; sizeBytes: number; documentLabel?: string | null } | null {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function DetailRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-4 py-3 border-b border-zinc-100 last:border-0">
      <span className="w-36 shrink-0 text-sm text-zinc-400">{label}</span>
      <span className="text-sm text-zinc-900">{children}</span>
    </div>
  );
}

function Section({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="rounded-lg border border-zinc-200 bg-white">
      <div className="border-b border-zinc-100 px-5 py-3.5">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">
          {title}
        </h2>
      </div>
      <div className="px-5">{children}</div>
    </div>
  );
}

// Compact jurisdiction/AHJ metadata surface (Commit 3) — distinguishes the
// user-entered free-text `jurisdiction` field (shown separately, in the
// Details rows above) from Counterparty's server-controlled resolved
// permitting authority. Renders one of five safe states via
// formatJurisdictionDisplay(); never shows a raw JurisdictionId,
// ResolutionStatus enum value, resolutionSource machine string, or FIPS
// code. Deliberately does NOT claim local legal-rule coverage even when a
// local authority is suggested/confirmed — no LA County rule pack exists.
function JurisdictionResolutionDetail({
  resolvedJurisdictionId,
  resolutionStatus,
  resolutionSource,
  submissionId,
  confirmError,
}: {
  resolvedJurisdictionId: string | null;
  resolutionStatus: ResolutionStatus;
  resolutionSource: string | null;
  submissionId: string;
  confirmError: boolean;
}) {
  const display = formatJurisdictionDisplay(resolvedJurisdictionId, resolutionStatus);
  const sourceLabel = formatResolutionSourceLabel(resolutionSource);

  let rowLabel = "Permitting authority";
  let value: React.ReactNode;
  let helper: string | null = null;
  let showLocalCoverageNote = false;
  let showConfirm = false;
  let sourceLink: { sourceName: string; sourceUrl: string } | null = null;

  switch (display.status) {
    case "UNRESOLVED":
      value = <span className="text-zinc-400">Not resolved</span>;
      helper = "Counterparty could not determine a trusted permitting authority from this address.";
      break;
    case "STATE_RESOLVED":
      rowLabel = "Jurisdiction";
      value = display.displayName;
      helper = sourceLabel ? `${sourceLabel} for this address.` : null;
      break;
    case "LOCAL_SUGGESTED":
      rowLabel = "Suggested permitting authority";
      value = display.displayName;
      helper = "Not yet confirmed.";
      showLocalCoverageNote = true;
      showConfirm = true;
      sourceLink = getJurisdictionSourceLink(display.jurisdictionId);
      break;
    case "LOCAL_CONFIRMED":
      rowLabel = "Confirmed permitting authority";
      value = display.displayName;
      helper = "Confirmed by user.";
      showLocalCoverageNote = true;
      sourceLink = getJurisdictionSourceLink(display.jurisdictionId);
      break;
    case "AMBIGUOUS":
      value = <span className="text-zinc-400">Needs confirmation</span>;
      helper =
        "Counterparty could not uniquely determine the local permitting authority for this address.";
      break;
    case "UNKNOWN":
      value = <span className="text-zinc-400">Not resolved</span>;
      break;
  }

  return (
    <>
      {confirmError && (
        <div className="py-3 border-b border-zinc-100">
          <p className="rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
            Could not confirm this authority — the submission may have changed. Refresh and try again.
          </p>
        </div>
      )}
      <DetailRow label={rowLabel}>{value}</DetailRow>
      <div className="py-3 border-b border-zinc-100 last:border-0">
        {helper && <p className="text-xs text-zinc-400">{helper}</p>}
        {showLocalCoverageNote && (
          <p className="mt-1 text-xs text-zinc-400">
            Jurisdiction resolution identifies the permitting authority; local rule coverage may vary.
          </p>
        )}
        {showConfirm && (
          <form action={confirmJurisdiction} className="mt-2 flex flex-wrap items-center gap-2">
            <input type="hidden" name="submissionId" value={submissionId} />
            <ConfirmAuthorityButton />
            <span className="text-xs text-zinc-400">
              Not correct? Edit the project address or leave this authority unconfirmed.
            </span>
          </form>
        )}
        {sourceLink && (
          <p className="mt-1 text-xs text-zinc-400">
            Authority source
            <span className="mx-1 text-zinc-300">·</span>
            <a
              href={sourceLink.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:text-zinc-600"
            >
              {sourceLink.sourceName}
            </a>
          </p>
        )}
        <p className="mt-1.5 text-xs text-zinc-300">
          This product uses the Census Bureau Data API but is not endorsed or certified by the Census
          Bureau.
        </p>
      </div>
    </>
  );
}

// Compact Coastal Zone applicability-fact display (Commit 3 — Coastal Zone
// gating closeout). Reads the CURRENT Submission-level fact only, via the
// SAME getCoastalZoneStatus() the LOCAL rule-pack gate consults (lib/rules/
// select-pack.ts) — never a per-Review snapshot, and never implies a
// historical Review actually applied a Coastal Zone-gated pack (no
// production LOCAL pack exists yet). No edit/confirm control: this is a
// server-resolved fact, never a user-assertable value. Source attribution
// is a short static label deliberately kept in sync by hand with
// COASTAL_ZONE_SOURCE.authority (lib/geo/coastal-zone-source.ts) — no raw
// endpoint URL, coordinates, or ArcGIS field names are ever shown here.
function CoastalZoneDetail({
  facts,
}: {
  facts: { factKey: string; factValue: string; source: string }[];
}) {
  const status = getCoastalZoneStatus(facts);

  return (
    <>
      <DetailRow label="Coastal Zone">{COASTAL_ZONE_STATUS_LABELS[status]}</DetailRow>
      <div className="py-3 border-b border-zinc-100 last:border-0">
        <p className="text-xs text-zinc-400">
          Coastal Zone status is a screening result used for rule applicability; boundary-edge cases may
          require authority review.
        </p>
        {status !== "UNKNOWN" && (
          <p className="mt-1 text-xs text-zinc-400">Source: California Coastal Commission boundary data</p>
        )}
      </div>
    </>
  );
}

type ReviewRecord = NonNullable<
  Awaited<ReturnType<typeof getSubmission>>
>["reviews"][number];

// Small, visually secondary presentation of an issue's model-generated
// codeReference (see format-code-reference.ts) — an unverified suggestion,
// never resolved against a jurisdiction code or any source Counterparty
// supplied. Deliberately styled and worded so it cannot be mistaken for the
// grounded Evidence disclosure below it. Renders nothing when there's no
// codeReference, matching the existing null-handling behavior.
function IssueCodeReference({ codeReference }: { codeReference: string | null }) {
  const formatted = formatCodeReferenceLabel(codeReference);
  if (!formatted) return null;

  return (
    <p className="mt-2 text-xs text-zinc-400">
      {formatted.label}
      <span className="mx-1 text-zinc-300">·</span>
      <span className="text-zinc-400">Unverified</span>
      <br />
      {formatted.value}
    </p>
  );
}

// Structured next-step guidance for one issue (see lib/reviews/format-
// remediation.ts) — deliberately styled as a distinct blue-tinted callout so
// it cannot be mistaken for the muted, secondary Evidence disclosure or the
// "Unverified" codeReference label below it: this is the primary actionable
// content for the issue, not supporting/provenance detail. Always fully
// visible (no <details>/click-to-reveal). Renders nothing when there's no
// remediation — including every historical row created before these columns
// existed, and any row that fails to reconstruct safely (see
// parseRemediation()'s doc comment).
function IssueRemediationSection({
  remediationActionType,
  remediationAction,
  remediationTarget,
}: {
  remediationActionType: string | null;
  remediationAction: string | null;
  remediationTarget: string | null;
}) {
  const remediation = parseRemediation({ remediationActionType, remediationAction, remediationTarget });
  const formatted = formatRemediationForDisplay(remediation);
  if (!formatted) return null;

  return (
    <div className="mt-2 rounded-md border border-blue-100 bg-blue-50 px-3 py-2">
      <p className="text-xs font-semibold text-blue-800">
        {REMEDIATION_HEADING}
        <span className="ml-1.5 font-normal text-blue-400">· {formatted.label}</span>
      </p>
      <p className="mt-0.5 text-sm text-blue-900">{formatted.action}</p>
      {formatted.target && (
        <p className="mt-0.5 text-xs text-blue-600">Required document: {formatted.target}</p>
      )}
    </div>
  );
}

// Small, visually secondary disclosure of an issue's resolved evidence
// (lib/ai/reviewer.ts's EvidenceItem[] snapshot, persisted verbatim on the
// ReviewIssue). Renders nothing at all when there's no evidence — historical
// pre-migration rows default to an empty array, so this is also how those
// render: no "Evidence" heading, no empty-state message.
//
// DOCUMENT_EXCERPT items additionally carry `excerpt` (the server-extracted
// document text formatEvidenceForDisplay() split out — see
// lib/reviews/format-evidence.ts), rendered in a quote-style block below the
// source/page label so it's visibly distinct from the model-written issue
// `description` prose above it. This is verified, server-supplied text (not
// a model claim), so it deliberately does NOT get the "Unverified" styling
// IssueCodeReference uses — see that component's comment for the boundary
// between the two.
//
// JURISDICTION_RULE items additionally carry `officialSource` (see
// lib/reviews/format-evidence.ts) — rendered as "Official source" plus a
// link when a valid HTTPS sourceUrl survived that module's own validation,
// or plain source-name text when it didn't. Never a raw evidence id, never
// `legalEffect`/`reviewerGuidance`/applicability text (the formatter never
// carries those fields through to `officialSource` in the first place).
function IssueEvidence({ evidence }: { evidence: unknown }) {
  const items = formatEvidenceForDisplay(parseEvidenceItems(evidence));
  if (items.length === 0) return null;

  return (
    <details className="group mt-2">
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 text-xs text-zinc-400 hover:text-zinc-600">
        Evidence
        <span className="inline-block text-[10px] transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <ul className="mt-1 space-y-1 pl-3">
        {items.map((item, i) => (
          <li key={i} className="text-xs text-zinc-500">
            {item.text}
            {item.excerpt && (
              <blockquote className="mt-0.5 border-l-2 border-zinc-200 pl-2 italic text-zinc-500">
                {item.excerpt}
              </blockquote>
            )}
            {item.officialSource && (
              <p className="mt-0.5 text-zinc-400">
                Official source
                {item.officialSource.sourceUrl ? (
                  <>
                    <span className="mx-1 text-zinc-300">·</span>
                    <a
                      href={item.officialSource.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-zinc-600"
                    >
                      {item.officialSource.sourceName ?? "View source"}
                    </a>
                  </>
                ) : (
                  item.officialSource.sourceName && (
                    <>
                      <span className="mx-1 text-zinc-300">·</span>
                      {item.officialSource.sourceName}
                    </>
                  )
                )}
              </p>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function IssueSummaryChips({
  issues,
}: {
  issues: ReviewRecord["issues"];
}) {
  const criticalCount = issues.filter((i) => i.severity === "CRITICAL").length;
  const majorCount = issues.filter((i) => i.severity === "MAJOR").length;
  const minorCount = issues.filter((i) => i.severity === "MINOR").length;

  if (issues.length === 0) return null;

  return (
    <div className="flex items-center gap-2">
      {criticalCount > 0 && (
        <span className="inline-flex items-center rounded-md bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
          {criticalCount} critical
        </span>
      )}
      {majorCount > 0 && (
        <span className="inline-flex items-center rounded-md bg-amber-50 px-2 py-0.5 text-xs font-medium text-amber-700">
          {majorCount} major
        </span>
      )}
      {minorCount > 0 && (
        <span className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-600">
          {minorCount} minor
        </span>
      )}
    </div>
  );
}

function ReviewBody({ review }: { review: ReviewRecord }) {
  const parsedArtifacts = review.snapshotArtifacts
    .map(parseSnapshotArtifact)
    .filter((a): a is NonNullable<typeof a> => a !== null);
  // Based entirely on THIS review's own persisted rulePacks provenance —
  // never the current Submission's jurisdiction/resolution state. See
  // formatRulePacksLabel()'s doc comment.
  const rulePacksLabel = formatRulePacksLabel(review.rulePacks);

  return (
    <>
      {/* Summary */}
      <p className="mb-4 text-sm text-zinc-700">{review.summary}</p>

      {/* Issue counts */}
      {review.issues.length > 0 && (
        <div className="mb-4">
          <IssueSummaryChips issues={review.issues} />
        </div>
      )}

      {/* Individual issues */}
      {review.issues.length > 0 && (
        <div className="mb-4 space-y-2">
          {review.issues.map((issue) => (
            <div
              key={issue.id}
              className="rounded-lg border border-zinc-100 bg-zinc-50 px-4 py-3"
            >
              <div className="flex items-center gap-2 mb-1">
                <span
                  className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${SEVERITY_STYLES[issue.severity]}`}
                >
                  {issue.severity.charAt(0) + issue.severity.slice(1).toLowerCase()}
                </span>
                <span className="text-xs font-medium text-zinc-700">
                  {issue.category}
                </span>
              </div>
              <p className="text-sm text-zinc-600">{issue.description}</p>
              <IssueRemediationSection
                remediationActionType={issue.remediationActionType}
                remediationAction={issue.remediationAction}
                remediationTarget={issue.remediationTarget}
              />
              <IssueCodeReference codeReference={issue.codeReference} />
              <IssueEvidence evidence={issue.evidence} />
            </div>
          ))}
        </div>
      )}

      {/* Missing docs */}
      {review.missingDocs.length > 0 && (
        <div className="mb-4">
          <p className="mb-1.5 text-xs font-medium text-zinc-400">
            Missing Documentation
          </p>
          <ul className="space-y-1">
            {review.missingDocs.map((doc, i) => (
              <li key={i} className="flex items-start gap-2 text-sm text-zinc-600">
                <span className="mt-1 text-zinc-300">–</span>
                {doc}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Artifact snapshot */}
      <div className="pt-3 border-t border-zinc-100">
        <p className="mb-1.5 text-xs font-medium text-zinc-400">
          Documents at review time
        </p>
        {parsedArtifacts.length > 0 ? (
          <ul className="space-y-0.5">
            {parsedArtifacts.map((a, i) => (
              <li key={i} className="text-xs text-zinc-500">
                {a.fileName}
                {a.documentLabel && (
                  <span className="ml-1.5 text-zinc-400">[{a.documentLabel}]</span>
                )}
                <span className="ml-1.5 text-zinc-300">{formatBytes(a.sizeBytes)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-zinc-400">None attached</p>
        )}
      </div>

      {/* Review details — visually secondary execution provenance, not a debug panel */}
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 border-t border-zinc-100 pt-3 text-xs text-zinc-300">
        <span>Model: {review.modelVersion}</span>
        <span>Prompt: {review.promptVersion}</span>
        <span>
          Profile: {formatReviewProfileLabel(review.reviewProfileId, review.reviewProfileVersion)}
        </span>
        {rulePacksLabel && <span>Rule packs: {rulePacksLabel}</span>}
        <span>Generated: {formatDate(review.createdAt)}</span>
      </div>
      {hasJurisdictionRuleEvidence(review.issues) && (
        <p className="mt-1.5 text-xs text-zinc-300">
          Sources are provided for review context; the applicable authority having jurisdiction remains authoritative.
        </p>
      )}
    </>
  );
}

function ReviewDeltaSection({
  review,
  previousReview,
}: {
  review: ReviewRecord;
  previousReview: ReviewRecord;
}) {
  const delta = computeDelta(review, previousReview);

  return (
    <div className="mb-4 rounded-lg border border-zinc-100 bg-zinc-50 px-4 py-3">
      <p className="mb-2 text-xs font-medium text-zinc-400">
        Changes since revision {previousReview.revisionNumber}
      </p>
      {!delta.hasChanges ? (
        <p className="text-xs text-zinc-400">No changes since the previous review.</p>
      ) : (
        <div className="space-y-2">
          {delta.resolved.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-green-700">Resolved</p>
              <ul className="space-y-0.5">
                {delta.resolved.map((issue, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-zinc-600">
                    <span className="mt-0.5 shrink-0 font-semibold text-green-600">✓</span>
                    <span>
                      <span className="font-medium">{issue.category}</span>
                      {": "}
                      {issue.description}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {delta.introduced.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-red-700">Introduced</p>
              <ul className="space-y-0.5">
                {delta.introduced.map((issue, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-zinc-600">
                    <span className="mt-0.5 shrink-0 font-semibold text-red-500">+</span>
                    <span>
                      <span className="font-medium">{issue.category}</span>
                      {": "}
                      {issue.description}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {delta.persisted.length > 0 && (delta.resolved.length > 0 || delta.introduced.length > 0) && (
            <div>
              <p className="mb-1 text-xs font-medium text-zinc-500">Still present</p>
              <ul className="space-y-0.5">
                {delta.persisted.map((issue, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-zinc-500">
                    <span className="mt-0.5 shrink-0">→</span>
                    <span>
                      <span className="font-medium">{issue.category}</span>
                      {": "}
                      {issue.description}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {delta.docsResolved.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-green-700">Resolved documents</p>
              <ul className="space-y-0.5">
                {delta.docsResolved.map((doc, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-zinc-600">
                    <span className="mt-0.5 shrink-0 font-semibold text-green-600">✓</span>
                    {doc}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {delta.docsAdded.length > 0 && (
            <div>
              <p className="mb-1 text-xs font-medium text-amber-700">Newly missing documents</p>
              <ul className="space-y-0.5">
                {delta.docsAdded.map((doc, i) => (
                  <li key={i} className="flex items-start gap-1.5 text-xs text-zinc-600">
                    <span className="mt-0.5 shrink-0 font-semibold text-amber-600">+</span>
                    {doc}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ReviewCard({
  review,
  isLatest,
  previousReview,
  submissionId,
  nextRevisionNumber,
}: {
  review: ReviewRecord;
  isLatest: boolean;
  previousReview?: ReviewRecord;
  submissionId: string;
  nextRevisionNumber?: number;
}) {
  const header = (
    <div className={`border-l-2 pl-3 ${VERDICT_BORDER[review.verdict]}`}>
      <div className="flex items-center gap-2.5">
        <span className="text-xs font-semibold text-zinc-500">
          Revision {review.revisionNumber}
        </span>
        {isLatest && (
          <span className="inline-flex items-center rounded-full bg-zinc-100 px-2 py-0.5 text-xs font-medium text-zinc-500">
            Latest
          </span>
        )}
        <span
          className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${VERDICT_STYLES[review.verdict]}`}
        >
          {VERDICT_LABELS[review.verdict]}
        </span>
        <span className="ml-auto text-xs text-zinc-400">
          {formatDate(review.createdAt)}
        </span>
      </div>
    </div>
  );

  if (isLatest) {
    return (
      <div className="py-5 border-b border-zinc-100 last:border-0">
        <div className="mb-4">{header}</div>
        {previousReview && (
          <ReviewDeltaSection review={review} previousReview={previousReview} />
        )}
        <ReviewBody review={review} />
      </div>
    );
  }

  // Older reviews: collapsed by default
  return (
    <details className="group border-b border-zinc-100 last:border-0">
      <summary className="flex cursor-pointer list-none items-center gap-3 py-4">
        <div className={`flex-1 border-l-2 pl-3 ${VERDICT_BORDER[review.verdict]}`}>
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="text-xs font-semibold text-zinc-500">
              Revision {review.revisionNumber}
            </span>
            <span
              className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${VERDICT_STYLES[review.verdict]}`}
            >
              {VERDICT_LABELS[review.verdict]}
            </span>
            <span className="text-xs text-zinc-400">{formatDate(review.createdAt)}</span>
            <IssueSummaryChips issues={review.issues} />
          </div>
        </div>
        <span className="inline-block shrink-0 text-sm text-zinc-300 transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="pb-5">
        <ReviewBody review={review} />
        {nextRevisionNumber !== undefined && (
          <div className="mt-3 pt-3 border-t border-zinc-100">
            <Link
              href={`/submissions/${submissionId}/compare?from=${review.revisionNumber}&to=${nextRevisionNumber}`}
              className="text-xs text-zinc-400 hover:text-zinc-600"
            >
              Compare rev {review.revisionNumber} → rev {nextRevisionNumber}
            </Link>
          </div>
        )}
      </div>
    </details>
  );
}

// ---------------------------------------------------------------------------
// Not found
// ---------------------------------------------------------------------------

function NotFound() {
  return (
    <div className="p-8">
      <Link
        href="/submissions"
        className="text-sm text-zinc-400 hover:text-zinc-600"
      >
        ← Submissions
      </Link>
      <div className="mt-16 flex flex-col items-center text-center">
        <p className="text-sm font-medium text-zinc-900">Submission not found</p>
        <p className="mt-1 text-sm text-zinc-500">
          This submission doesn&apos;t exist or you don&apos;t have access to it.
        </p>
        <Link
          href="/submissions"
          className="mt-4 text-sm text-zinc-500 underline underline-offset-4 hover:text-zinc-700"
        >
          View all submissions
        </Link>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function SubmissionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    review_error?: string;
    upload_error?: string;
    confirm_error?: string;
    returnTo?: string;
  }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { id } = await params;
  const { review_error, upload_error, confirm_error, returnTo: rawReturnTo } = await searchParams;
  const backUrl = /^\/submissions(\?.*)?$/.test(rawReturnTo ?? "") ? rawReturnTo! : "/submissions";
  const workspaceId = await getWorkspaceId(user.id);
  const submission = await getSubmission(id, workspaceId);

  if (!submission) return <NotFound />;

  const profile = selectProfile(submission.permitType, submission.projectType);
  const coverage = computeCoverage(profile.requiredDocuments, submission.artifacts);
  const activeJob = getActiveReviewJob(submission.reviewJobs);
  // Fresh per server render: a page refresh gets a new token (harmless — the
  // active-job precheck in requestReview() still prevents a duplicate active
  // job), while a genuinely new render after the job reaches a terminal
  // state naturally gets a new token for a legitimate new review.
  const idempotencyToken = crypto.randomUUID();

  // Generate signed download URLs for artifacts (1-hour expiry)
  const adminClient = createAdminClient();
  const artifactsWithUrls = await Promise.all(
    submission.artifacts.map(async (a) => {
      const { data } = await adminClient.storage
        .from("artifacts")
        .createSignedUrl(a.storagePath, 3600);
      return { ...a, signedUrl: data?.signedUrl ?? null };
    })
  );

  return (
    <div className="p-8">
      {/* Header */}
      <div className="mb-6">
        <Link
          href={backUrl}
          className="text-sm text-zinc-400 hover:text-zinc-600"
        >
          ← Submissions
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg font-semibold text-zinc-900">
                {submission.title}
              </h1>
              <span
                className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[submission.status]}`}
              >
                {STATUS_LABELS[submission.status]}
              </span>
            </div>
            <p className="mt-1 text-sm text-zinc-500">{submission.address}</p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-3">
            <Link
              href={`/submissions/${submission.id}/edit?returnTo=${encodeURIComponent(backUrl)}`}
              className={buttonVariants({ variant: "ghost", size: "sm" })}
            >
              Edit
            </Link>
            <DuplicateButton submissionId={submission.id} />
            <SaveTemplateButton
              submissionId={submission.id}
              defaultName={submission.title}
            />
            {submission.reviews.length > 0 && (
              <Link
                href={`/submissions/${submission.id}/report`}
                className="text-sm text-zinc-500 hover:text-zinc-700"
              >
                Print report
              </Link>
            )}
            {submission.reviews.length >= 2 && (
              <Link
                href={`/submissions/${submission.id}/compare`}
                className="text-sm text-zinc-500 hover:text-zinc-700"
              >
                Compare revisions
              </Link>
            )}
            <DeleteButton submissionId={submission.id} title={submission.title} />
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-6 max-w-2xl">
        {/* Details */}
        <Section title="Details">
          <DetailRow label="Jurisdiction">{submission.jurisdiction}</DetailRow>
          <DetailRow label="Permit Type">
            <span className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
              {PERMIT_TYPE_LABELS[submission.permitType]}
            </span>
          </DetailRow>
          <DetailRow label="Project Type">
            {PROJECT_TYPE_LABELS[submission.projectType]}
          </DetailRow>
          <DetailRow label="Scope of Work">
            <span className="whitespace-pre-wrap">{submission.scopeOfWork}</span>
          </DetailRow>
          {submission.reviewContext && (
            <DetailRow label="Review Context">
              <span className="whitespace-pre-wrap">{submission.reviewContext}</span>
            </DetailRow>
          )}
          <DetailRow label="Created">{formatDate(submission.createdAt)}</DetailRow>
          <DetailRow label="Updated">{formatDate(submission.updatedAt)}</DetailRow>
          <JurisdictionResolutionDetail
            resolvedJurisdictionId={submission.resolvedJurisdictionId}
            resolutionStatus={submission.resolutionStatus}
            resolutionSource={submission.resolutionSource}
            submissionId={submission.id}
            confirmError={confirm_error === "1"}
          />
          <CoastalZoneDetail facts={submission.applicabilityFacts} />
        </Section>

        {/* Expected Documents */}
        <Section title="Expected Documents">
          <div className="py-4">
            <p className="mb-3 text-xs text-zinc-400">{profile.displayName}</p>
            <ul className="mb-4 space-y-1.5">
              {profile.requiredDocuments.map((doc, i) => {
                const isCovered = coverage.covered.includes(doc);
                const isLikelyCovered =
                  !isCovered && coverage.likelyCovered.some((lc) => lc.docLabel === doc);
                return (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <span
                      className={`mt-0.5 shrink-0 text-xs font-semibold ${
                        isCovered
                          ? "text-green-600"
                          : isLikelyCovered
                          ? "text-amber-500"
                          : "text-zinc-300"
                      }`}
                    >
                      {isCovered ? "✓" : isLikelyCovered ? "~" : "–"}
                    </span>
                    <span className={isCovered ? "text-zinc-700" : "text-zinc-500"}>
                      {doc}
                    </span>
                  </li>
                );
              })}
            </ul>
            {coverage.likelyCovered.filter(
              (lc) => !profile.requiredDocuments.includes(lc.docLabel)
            ).length > 0 && (
              <div className="mb-3 pt-3 border-t border-zinc-100">
                <p className="mb-1.5 text-xs font-medium text-zinc-400">
                  Likely covered by attached bundle
                </p>
                <ul className="space-y-1">
                  {coverage.likelyCovered
                    .filter((lc) => !profile.requiredDocuments.includes(lc.docLabel))
                    .map((lc, i) => (
                      <li key={i} className="flex items-start gap-2 text-sm">
                        <span className="mt-0.5 shrink-0 text-xs font-semibold text-amber-500">
                          ~
                        </span>
                        <span className="text-zinc-500">
                          {lc.docLabel}
                          <span className="ml-1 text-xs text-zinc-400">
                            (not individually confirmed)
                          </span>
                        </span>
                      </li>
                    ))}
                </ul>
              </div>
            )}
            <div className="mb-3 flex flex-wrap gap-1.5">
              {profile.focusAreas.map((area, i) => (
                <span
                  key={i}
                  className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600"
                >
                  {area}
                </span>
              ))}
            </div>
            <p className="text-xs text-zinc-400">
              Typical requirements. Confirm with your jurisdiction. Mark
              uploaded files with a document type to track coverage.
            </p>
          </div>
        </Section>

        {/* Attachments */}
        <Section title="Attachments">
          <div className="py-4 border-b border-zinc-100">
            {upload_error && (
              <p className="mb-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
                Upload failed. Check that the file is valid and try again.
              </p>
            )}
            <form action={uploadArtifact} className="flex items-center gap-3">
              <input type="hidden" name="submissionId" value={submission.id} />
              <input
                type="file"
                name="file"
                className="text-sm text-zinc-600 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-zinc-700 hover:file:bg-zinc-200"
              />
              <UploadButton />
            </form>
          </div>

          {artifactsWithUrls.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-zinc-500">No files attached yet.</p>
            </div>
          ) : (
            <ul className="divide-y divide-zinc-100">
              {artifactsWithUrls.map((a) => (
                <li key={a.id} className="flex items-start gap-3 py-3">
                  <div className="min-w-0 flex-1">
                    {a.signedUrl ? (
                      <a
                        href={a.signedUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="truncate text-sm font-medium text-zinc-900 hover:text-zinc-600"
                      >
                        {a.fileName}
                      </a>
                    ) : (
                      <span className="truncate text-sm font-medium text-zinc-900">
                        {a.fileName}
                      </span>
                    )}
                    <p className="mt-0.5 text-xs text-zinc-400">
                      {formatBytes(a.sizeBytes)}
                    </p>
                  </div>
                  <form action={labelArtifact} className="shrink-0">
                    <input type="hidden" name="artifactId" value={a.id} />
                    <input type="hidden" name="submissionId" value={submission.id} />
                    <LabelSelect
                      name="documentLabel"
                      defaultValue={a.documentLabel ?? ""}
                      className="rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700 outline-none focus:border-zinc-400 focus:ring-2 focus:ring-ring/20 max-w-52"
                    >
                      <option value="">(unlabeled)</option>
                      {profile.requiredDocuments.map((doc) => (
                        <option key={doc} value={doc}>
                          {doc}
                        </option>
                      ))}
                      <option value="Other">Other</option>
                    </LabelSelect>
                  </form>
                  <form action={deleteArtifact} className="shrink-0 pt-0.5">
                    <input type="hidden" name="artifactId" value={a.id} />
                    <input type="hidden" name="submissionId" value={submission.id} />
                    <button
                      type="submit"
                      className="text-xs text-red-500 hover:text-red-700 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      Remove
                    </button>
                  </form>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Reviews */}
        <Section title="Reviews">
          <div className="py-4 border-b border-zinc-100">
            {review_error && (
              <p className="mb-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
                Review failed. Check server logs for details.
              </p>
            )}
            <div className="flex items-center gap-3">
              <form action={requestReview}>
                <input type="hidden" name="submissionId" value={submission.id} />
                <input type="hidden" name="idempotencyToken" value={idempotencyToken} />
                <RequestReviewButton disabled={activeJob !== null} />
              </form>
              {activeJob && (
                <ReviewJobStatusView
                  submissionId={submission.id}
                  jobId={activeJob.id}
                  initialStatus={activeJob.status}
                />
              )}
            </div>
          </div>

          {submission.reviews.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-zinc-500">No reviews yet.</p>
              <p className="mt-1 text-xs text-zinc-400">
                Request a review above to get AI feedback on your submission.
              </p>
            </div>
          ) : (
            <>
              {submission.reviews.length >= 3 && (() => {
                const latestRevNum = submission.reviews[0].revisionNumber;
                const firstRevNum  = submission.reviews[submission.reviews.length - 1].revisionNumber;
                return (
                  <div className="py-3 border-b border-zinc-100">
                    <Link
                      href={`/submissions/${submission.id}/compare?from=${firstRevNum}&to=${latestRevNum}`}
                      className="text-xs text-zinc-400 hover:text-zinc-600"
                    >
                      Compare rev {firstRevNum} → rev {latestRevNum}
                    </Link>
                  </div>
                );
              })()}
              <ReviewCard
                review={submission.reviews[0]}
                isLatest
                previousReview={submission.reviews[1]}
                submissionId={submission.id}
              />
              {submission.reviews.slice(1).map((review, i) => (
                <ReviewCard
                  key={review.id}
                  review={review}
                  isLatest={false}
                  submissionId={submission.id}
                  nextRevisionNumber={submission.reviews[i].revisionNumber}
                />
              ))}
            </>
          )}
        </Section>
      </div>
    </div>
  );
}
