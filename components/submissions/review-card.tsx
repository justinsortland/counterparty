import Link from "next/link";
import { computeDelta } from "@/lib/ai/review-delta";
import { parseEvidenceItems, formatEvidenceForDisplay, hasJurisdictionRuleEvidence } from "@/lib/reviews/format-evidence";
import { formatCodeReferenceLabel } from "@/lib/reviews/format-code-reference";
import { parseRemediation, formatRemediationForDisplay, REMEDIATION_HEADING } from "@/lib/reviews/format-remediation";
import { formatReviewProfileLabel, formatRulePacksLabel } from "@/lib/reviews/format-review-provenance";
import type { ReviewRulePackProvenanceEntry } from "@/lib/reviews/format-review-provenance";
import type { ReviewVerdict } from "@prisma/client";
import { SeverityBadge, SeverityCounts, VerdictBadge } from "./badges";
import { formatBytes, formatDate } from "./presentation";
import type { ReviewIssueData } from "./types";

export type ReviewRecord = {
  id: string;
  revisionNumber: number;
  verdict: ReviewVerdict;
  summary: string;
  missingDocs: string[];
  snapshotArtifacts: string[];
  // Null when no model produced the review; the line is then omitted
  modelVersion: string | null;
  promptVersion: string | null;
  reviewProfileId: string | null;
  reviewProfileVersion: string | null;
  createdAt: Date;
  rulePacks: ReviewRulePackProvenanceEntry[];
  issues: (ReviewIssueData & { id: string })[];
};

const VERDICT_BORDER: Record<ReviewVerdict, string> = {
  LIKELY_APPROVE: "border-l-green-300",
  CONDITIONAL: "border-l-amber-300",
  LIKELY_REJECT: "border-l-red-300",
};

function parseSnapshotArtifact(
  s: string
): { fileName: string; mimeType: string; sizeBytes: number; documentLabel?: string | null } | null {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

// Small, visually secondary presentation of an issue's model-generated
// codeReference (see format-code-reference.ts) — an unverified suggestion,
// never resolved against a jurisdiction code or any source Counterparty
// supplied. Deliberately styled and worded so it cannot be mistaken for the
// grounded Evidence disclosure below it. Renders nothing when there's no
// codeReference, matching the existing null-handling behavior.
export function IssueCodeReference({ codeReference }: { codeReference: string | null }) {
  const formatted = formatCodeReferenceLabel(codeReference);
  if (!formatted) return null;

  return (
    <p className="mt-2 text-xs text-zinc-600">
      {formatted.label}
      <span className="mx-1 text-zinc-600">·</span>
      <span className="text-zinc-600">Unverified</span>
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
export function IssueRemediationSection({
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
        <span className="ml-1.5 font-normal text-blue-700">· {formatted.label}</span>
      </p>
      <p className="mt-0.5 text-sm text-blue-900">{formatted.action}</p>
      {formatted.target && (
        <p className="mt-0.5 text-xs text-blue-700">Required document: {formatted.target}</p>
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
export function IssueEvidence({ evidence, defaultOpen }: { evidence: unknown; defaultOpen?: boolean }) {
  const items = formatEvidenceForDisplay(parseEvidenceItems(evidence));
  if (items.length === 0) return null;

  return (
    <details className="group mt-2 not-open:print:hidden" open={defaultOpen}>
      <summary className="tap-target inline-flex cursor-pointer list-none items-center gap-1 text-xs text-zinc-600 hover:text-zinc-900">
        Evidence
        <span className="inline-block text-[10px] transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <ul className="mt-1 space-y-1 pl-3">
        {items.map((item, i) => (
          <li key={i} className="text-xs text-zinc-600">
            {item.text}
            {item.excerpt && (
              <blockquote className="mt-0.5 border-l-2 border-zinc-200 pl-2 italic text-zinc-600">
                {item.excerpt}
              </blockquote>
            )}
            {item.officialSource && (
              <p className="mt-0.5 text-zinc-600">
                Official source
                {item.officialSource.sourceUrl ? (
                  <>
                    <span className="mx-1 text-zinc-600">·</span>
                    <a
                      href={item.officialSource.sourceUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="underline underline-offset-2 hover:text-zinc-900"
                    >
                      {item.officialSource.sourceName ?? "View source"}
                    </a>
                  </>
                ) : (
                  item.officialSource.sourceName && (
                    <>
                      <span className="mx-1 text-zinc-600">·</span>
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

// The distinct next steps from a review's issues, in the order the issues are
// listed (most severe first). Each links to its finding. Severity is spelled out
// so the list makes sense on its own.
function NextSteps({ issues }: { issues: ReviewRecord["issues"] }) {
  const steps = issues.flatMap((issue) => {
    const step = formatRemediationForDisplay(parseRemediation(issue));
    return step ? [{ issue, action: step.action }] : [];
  });
  if (steps.length === 0) return null;

  return (
    <div className="mb-5">
      <h3 className="mb-2 text-sm font-semibold text-zinc-900">Recommended next steps</h3>
      <ol className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
        {steps.map(({ issue, action }, i) => (
          <li key={issue.id} className="flex items-start gap-3 px-3.5 py-2.5 text-sm">
            <span aria-hidden="true" className="w-4 shrink-0 tabular-nums text-zinc-600">{i + 1}</span>
            <div className="min-w-0 flex-1">
              <p className="text-zinc-900">{action}</p>
              <a href={`#${issue.id}`} className="tap-target text-xs text-zinc-600 underline-offset-2 hover:underline">
                For: {issue.category}
              </a>
            </div>
            <SeverityBadge severity={issue.severity} />
          </li>
        ))}
      </ol>
    </div>
  );
}

function MissingDocuments({ docs }: { docs: string[] }) {
  if (docs.length === 0) return null;
  return (
    <div className="mb-5">
      <h3 className="mb-1.5 text-sm font-semibold text-zinc-900">Missing documents</h3>
      <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-700 marker:text-zinc-400">
        {docs.map((doc) => <li key={doc}>{doc}</li>)}
      </ul>
    </div>
  );
}

function Findings({ issues }: { issues: ReviewRecord["issues"] }) {
  if (issues.length === 0) return null;
  return (
    <div className="mb-5">
      <h3 className="mb-2 text-sm font-semibold text-zinc-900">Findings</h3>
      <div className="space-y-2">
        {issues.map((issue) => (
          <div
            key={issue.id}
            id={issue.id}
            className="scroll-mt-16 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-3 target:border-ring"
          >
            <div className="mb-1 flex flex-wrap items-center gap-2">
              <SeverityBadge severity={issue.severity} />
              <span className="text-sm font-medium text-zinc-900">{issue.category}</span>
            </div>
            <p className="text-sm text-zinc-700">{issue.description}</p>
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
    </div>
  );
}

// What the review was based on and how it was produced. Kept for the record, and
// collapsed because it isn't something the reader needs to act on.
function ReviewRecordDetails({ review }: { review: ReviewRecord }) {
  const parsedArtifacts = review.snapshotArtifacts
    .map(parseSnapshotArtifact)
    .filter((a): a is NonNullable<typeof a> => a !== null);
  // Based entirely on THIS review's own persisted rulePacks provenance —
  // never the current Submission's jurisdiction/resolution state. See
  // formatRulePacksLabel()'s doc comment.
  const rulePacksLabel = formatRulePacksLabel(review.rulePacks);

  return (
    <details className="group border-t border-zinc-100 pt-3">
      <summary className="tap-target inline-flex cursor-pointer list-none items-center gap-1.5 text-sm text-zinc-600 hover:text-zinc-900">
        <span aria-hidden="true" className="inline-block transition-transform group-open:rotate-90">›</span>
        Documents and details for this review
      </summary>
      <div className="mt-2 text-xs text-zinc-600">
        <p className="mb-1.5 font-medium">Documents at review time</p>
        {parsedArtifacts.length > 0 ? (
          <ul className="space-y-1">
            {parsedArtifacts.map((a, i) => (
              <li key={i} className="break-words">
                <span className="text-zinc-900">{a.fileName}</span>
                {a.documentLabel && <> · {a.documentLabel}</>} · {formatBytes(a.sizeBytes)}
              </li>
            ))}
          </ul>
        ) : (
          <p>None attached</p>
        )}
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1">
          {review.modelVersion && <span>Model: {review.modelVersion}</span>}
          {review.promptVersion && <span>Prompt: {review.promptVersion}</span>}
          <span>
            Profile: {formatReviewProfileLabel(review.reviewProfileId, review.reviewProfileVersion)}
          </span>
          {rulePacksLabel && <span>Rule packs: {rulePacksLabel}</span>}
          <span>Generated: {formatDate(review.createdAt)}</span>
        </div>
      </div>
    </details>
  );
}

// Stays visible whenever a finding cites a jurisdiction rule.
function RuleSourceNote({ issues }: { issues: ReviewRecord["issues"] }) {
  if (!hasJurisdictionRuleEvidence(issues)) return null;
  return (
    <p className="mb-4 text-xs text-zinc-600">
      Sources are provided for review context; the applicable authority having jurisdiction remains authoritative.
    </p>
  );
}

export function LatestReview({
  review,
  previousReview,
  submissionHref,
}: {
  review: ReviewRecord;
  previousReview?: ReviewRecord;
  submissionHref: string;
}) {
  const delta = previousReview && computeDelta(review, previousReview);

  return (
    <div className="py-5">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <VerdictBadge verdict={review.verdict} className="px-3 py-1 text-sm font-semibold" />
        <SeverityCounts issues={review.issues} />
        <span className="text-sm text-zinc-600">
          Revision {review.revisionNumber} · {formatDate(review.createdAt)}
        </span>
      </div>
      <p className="mb-5 text-sm leading-relaxed text-zinc-700">{review.summary}</p>

      <NextSteps issues={review.issues} />

      {delta && (
        <p className="mb-5 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-sm text-zinc-700">
          <span>
            Since revision {previousReview.revisionNumber}:{" "}
            {delta.hasChanges || delta.persisted.length > 0
              ? `${delta.resolved.length} resolved, ${delta.persisted.length} still open, ${delta.introduced.length} new`
              : "no changes"}
          </span>
          <Link
            href={`${submissionHref}/compare?from=${previousReview.revisionNumber}&to=${review.revisionNumber}`}
            className="tap-target font-medium text-zinc-900 underline underline-offset-4"
          >
            See what changed
          </Link>
        </p>
      )}

      <MissingDocuments docs={review.missingDocs} />
      <Findings issues={review.issues} />
      <RuleSourceNote issues={review.issues} />
      <ReviewRecordDetails review={review} />
    </div>
  );
}

// Collapsed by default
export function EarlierReview({
  review,
  submissionHref,
  nextRevisionNumber,
}: {
  review: ReviewRecord;
  submissionHref: string;
  nextRevisionNumber: number;
}) {
  return (
    <details className="group border-b border-zinc-100 last:border-0">
      <summary className="flex cursor-pointer list-none items-center gap-3 py-4">
        <div className={`flex flex-1 flex-wrap items-center gap-2.5 border-l-2 pl-3 ${VERDICT_BORDER[review.verdict]}`}>
          <span className="text-sm font-medium text-zinc-900">Revision {review.revisionNumber}</span>
          <VerdictBadge verdict={review.verdict} />
          <span className="text-xs text-zinc-600">{formatDate(review.createdAt)}</span>
          <SeverityCounts issues={review.issues} />
        </div>
        <span aria-hidden="true" className="inline-block shrink-0 text-sm text-zinc-600 transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="pb-5">
        <p className="mb-5 text-sm leading-relaxed text-zinc-700">{review.summary}</p>
        <MissingDocuments docs={review.missingDocs} />
        <Findings issues={review.issues} />
        <RuleSourceNote issues={review.issues} />
        <ReviewRecordDetails review={review} />
        <Link
          href={`${submissionHref}/compare?from=${review.revisionNumber}&to=${nextRevisionNumber}`}
          className="tap-target mt-3 inline-block text-sm text-zinc-600 underline-offset-4 hover:text-zinc-900 hover:underline"
        >
          Compare revision {review.revisionNumber} with revision {nextRevisionNumber}
        </Link>
      </div>
    </details>
  );
}
