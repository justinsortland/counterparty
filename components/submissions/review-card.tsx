import Link from "next/link";
import { computeDelta } from "@/lib/ai/review-delta";
import { parseEvidenceItems, formatEvidenceForDisplay, hasJurisdictionRuleEvidence } from "@/lib/reviews/format-evidence";
import { formatCodeReferenceLabel } from "@/lib/reviews/format-code-reference";
import { parseRemediation, formatRemediationForDisplay, REMEDIATION_HEADING } from "@/lib/reviews/format-remediation";
import { formatReviewProfileLabel, formatRulePacksLabel } from "@/lib/reviews/format-review-provenance";
import type { ReviewRulePackProvenanceEntry } from "@/lib/reviews/format-review-provenance";
import type { ReviewVerdict } from "@prisma/client";
import { formatBytes, formatDate, SEVERITY_STYLES, VERDICT_LABELS, VERDICT_STYLES } from "./presentation";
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
        {review.modelVersion && <span>Model: {review.modelVersion}</span>}
        {review.promptVersion && <span>Prompt: {review.promptVersion}</span>}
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

export function ReviewCard({
  review,
  isLatest,
  previousReview,
  submissionHref,
  nextRevisionNumber,
}: {
  review: ReviewRecord;
  isLatest: boolean;
  previousReview?: ReviewRecord;
  submissionHref: string;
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
              href={`${submissionHref}/compare?from=${review.revisionNumber}&to=${nextRevisionNumber}`}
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
