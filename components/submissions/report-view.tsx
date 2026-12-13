import Link from "next/link";
import { selectProfile } from "@/lib/ai/review-profiles";
import { computeCoverage } from "@/lib/ai/document-coverage";
import type { ArtifactForCoverage } from "@/lib/ai/document-coverage";
import type { IssueSeverity, PermitType, ProjectType, ResolutionStatus, ReviewVerdict } from "@prisma/client";
import { formatCodeReferenceLabel } from "@/lib/reviews/format-code-reference";
import { parseEvidenceItems, formatEvidenceForDisplay, hasJurisdictionRuleEvidence } from "@/lib/reviews/format-evidence";
import { parseRemediation, formatRemediationForDisplay, REMEDIATION_HEADING } from "@/lib/reviews/format-remediation";
import { formatProjectLocation } from "@/lib/submissions/format-location";
import { formatJurisdictionDisplay } from "@/lib/submissions/jurisdiction-display";
import { formatRulePacksLabel } from "@/lib/reviews/format-review-provenance";
import type { ReviewRulePackProvenanceEntry } from "@/lib/reviews/format-review-provenance";
import { getCoastalZoneStatus } from "@/lib/geo/applicability-facts";
import {
  formatDateLong,
  PERMIT_TYPE_LABELS,
  PROJECT_TYPE_LABELS,
  SEVERITY_LABELS,
  SEVERITY_STYLES,
  VERDICT_LABELS,
  VERDICT_STYLES,
} from "./presentation";
import { PrintButton } from "./print-button";
import type { ApplicabilityFactData, ReviewIssueData } from "./types";

// Print-friendly presentation of an issue's model-generated codeReference
// (see lib/reviews/format-code-reference.ts) — an unverified suggestion,
// never resolved against a jurisdiction code. Mirrors the wording used on
// the main submission detail page so the distinction is consistent across
// surfaces; renders nothing when there's no codeReference.
function IssueCodeReference({ codeReference }: { codeReference: string | null }) {
  const formatted = formatCodeReferenceLabel(codeReference);
  if (!formatted) return null;

  return (
    <p className="mt-1 text-xs text-zinc-600">
      {formatted.label}
      <span className="mx-1 text-zinc-600">·</span>
      <span className="text-zinc-600">Unverified</span>
      <br />
      {formatted.value}
    </p>
  );
}

// Print-friendly rendering of an issue's structured next-step guidance (see
// lib/reviews/format-remediation.ts) — always fully visible (no
// <details>/click-to-reveal, same reasoning as ReportIssueEvidence below: a
// printed page can't include the result of a click a reader never made).
// Deliberately styled as a distinct blue-tinted callout, matching the
// submission detail page's IssueRemediationSection, so it reads as the
// issue's primary actionable content rather than supporting/provenance
// detail like Evidence or the "Unverified" codeReference label. Renders
// nothing when there's no remediation.
function ReportIssueRemediation({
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
    <div className="mt-1.5 rounded-md border border-blue-100 bg-blue-50 px-3 py-2">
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

// Print-friendly disclosure of an issue's resolved evidence (see
// lib/reviews/format-evidence.ts). Unlike the main submission detail page's
// interactive <details>-based IssueEvidence, this is always visible with no
// expansion required — a browser's print output can't include the result of
// a click a reader never made. Renders nothing at all when there's no
// evidence, matching the detail page's null-handling — historical
// pre-migration rows default to an empty array, so this is also how those
// render on the report: no "Evidence" heading, no empty-state message.
//
// JURISDICTION_RULE items additionally carry `officialSource` — rendered as
// "Official source" plus a link when a valid HTTPS sourceUrl survived
// format-evidence.ts's own validation. Because a printed page can't preserve
// a clickable href, the raw URL text is also shown (via a `print:`-only
// span) so the citation stays legible on paper/PDF, not just on screen.
function ReportIssueEvidence({ evidence }: { evidence: unknown }) {
  const items = formatEvidenceForDisplay(parseEvidenceItems(evidence));
  if (items.length === 0) return null;

  return (
    <div className="mt-1.5">
      <p className="text-xs font-medium text-zinc-600">Evidence</p>
      <ul className="mt-0.5 space-y-1 pl-3">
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
                      className="underline underline-offset-2"
                    >
                      {item.officialSource.sourceName ?? "View source"}
                    </a>
                    <span className="hidden print:inline"> ({item.officialSource.sourceUrl})</span>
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
    </div>
  );
}

export type ReportSubmissionData = {
  id: string;
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  resolvedJurisdictionId: string | null;
  resolutionStatus: ResolutionStatus;
  applicabilityFacts: ApplicabilityFactData[];
};

export type ReportReviewData = {
  revisionNumber: number;
  verdict: ReviewVerdict;
  summary: string;
  missingDocs: string[];
  snapshotArtifacts: string[];
  createdAt: Date;
  rulePacks: ReviewRulePackProvenanceEntry[];
  issues: ReviewIssueData[];
};

export function ReportView({
  submission,
  review,
  generatedAt,
  basePath = "",
}: {
  submission: ReportSubmissionData;
  review: ReportReviewData;
  generatedAt: Date;
  basePath?: string;
}) {
  // Compute coverage from the review's snapshot artifacts so it is
  // time-consistent with the verdict and issues — not affected by any
  // documents uploaded or removed after this review ran.
  const snapshotArtifacts: ArtifactForCoverage[] = review.snapshotArtifacts
    .map((s) => { try { return JSON.parse(s) as ArtifactForCoverage; } catch { return null; } })
    .filter((a): a is ArtifactForCoverage => a !== null);

  const profile = selectProfile(submission.permitType, submission.projectType);
  const coverage = computeCoverage(profile.requiredDocuments, snapshotArtifacts);

  // Smallest truthful report presentation of the resolved AHJ (Commit 3):
  // a USER_CONFIRMED local authority is shown as a confirmed fact; a
  // RESOLVED-but-not-yet-confirmed local candidate is labeled explicitly as
  // "Suggested" rather than presented as confirmed; state-level identity and
  // every other resolution state are omitted from the report entirely to
  // avoid implying a local determination that hasn't happened.
  const jurisdictionDisplay = formatJurisdictionDisplay(
    submission.resolvedJurisdictionId,
    submission.resolutionStatus
  );
  const permittingAuthorityLabel =
    jurisdictionDisplay.status === "LOCAL_CONFIRMED"
      ? `Permitting authority: ${jurisdictionDisplay.displayName}`
      : jurisdictionDisplay.status === "LOCAL_SUGGESTED"
        ? `Suggested permitting authority: ${jurisdictionDisplay.displayName}`
        : null;

  // Coastal Zone status (Commit 3 — Coastal Zone gating closeout). Included
  // on the report only when a trusted INSIDE/OUTSIDE fact exists — an
  // UNKNOWN fact is omitted here (same restrained "only show an affirmative
  // resolution" convention permittingAuthorityLabel above already uses for
  // UNRESOLVED/AMBIGUOUS) rather than adding an "Unknown" line to every
  // printed report. This is the Submission's CURRENT fact, not a snapshot
  // of what (if anything) this specific review actually relied on — no
  // production LOCAL pack exists yet, so no review's applicability
  // ever depends on this fact today.
  const coastalZoneStatus = getCoastalZoneStatus(submission.applicabilityFacts);
  const coastalZoneLabel =
    coastalZoneStatus === "INSIDE"
      ? "Coastal Zone: Inside"
      : coastalZoneStatus === "OUTSIDE"
        ? "Coastal Zone: Outside"
        : null;

  // Based entirely on THIS review's own persisted rulePacks provenance —
  // never the current Submission's jurisdiction/resolution state (see
  // formatRulePacksLabel()'s doc comment). Neutral wording ("Rule packs"),
  // never "Authoritative codes"/"Verified jurisdiction coverage", and never
  // implies state+local composition unless both child rows actually exist.
  const rulePacksLabel = formatRulePacksLabel(review.rulePacks);

  const criticalIssues = review.issues.filter((i) => i.severity === "CRITICAL");
  const majorIssues   = review.issues.filter((i) => i.severity === "MAJOR");
  const minorIssues   = review.issues.filter((i) => i.severity === "MINOR");

  const issueGroups = [
    { severity: "CRITICAL" as IssueSeverity, items: criticalIssues },
    { severity: "MAJOR"    as IssueSeverity, items: majorIssues },
    { severity: "MINOR"    as IssueSeverity, items: minorIssues },
  ].filter((g) => g.items.length > 0);

  return (
    <div className="min-h-screen bg-white print:min-h-0">
      {/* Screen-only toolbar */}
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-3 sm:px-8 print:hidden">
        <Link
          href={`${basePath}/submissions/${submission.id}`}
          className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
        >
          ← Submission
        </Link>
        <PrintButton />
      </div>

      {/* Report content */}
      <div className="mx-auto max-w-2xl px-4 py-8 sm:px-8 sm:py-10 print:px-0 print:py-0">
        {/* Report header */}
        <div className="mb-8 border-b border-zinc-200 pb-6">
          <p className="mb-1 text-xs font-semibold uppercase tracking-widest text-zinc-600">
            Permit Review Report
          </p>
          <h1 className="text-xl font-bold text-zinc-900 sm:text-2xl">{submission.title}</h1>
          <div className="mt-3 flex flex-wrap gap-x-6 gap-y-1 text-sm text-zinc-600">
            {formatProjectLocation(submission.address, submission.jurisdiction).map((part) => (
              <span key={part}>{part}</span>
            ))}
            <span>{PERMIT_TYPE_LABELS[submission.permitType]}</span>
            <span>{PROJECT_TYPE_LABELS[submission.projectType]}</span>
            {permittingAuthorityLabel && <span>{permittingAuthorityLabel}</span>}
            {coastalZoneLabel && <span>{coastalZoneLabel}</span>}
          </div>
        </div>

        {/* Review metadata + verdict */}
        <div className="mb-6 flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wide text-zinc-600">
              Revision {review.revisionNumber}
            </p>
            <p className="mt-0.5 text-sm text-zinc-600">{formatDateLong(review.createdAt)}</p>
          </div>
          <span
            className={`inline-flex items-center whitespace-nowrap rounded-full px-3 py-1 text-sm font-semibold ${VERDICT_STYLES[review.verdict]}`}
          >
            {VERDICT_LABELS[review.verdict]}
          </span>
        </div>

        {/* Summary */}
        <section className="mb-8">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-600">
            Summary
          </h2>
          <p className="text-sm leading-relaxed text-zinc-700">{review.summary}</p>
        </section>

        {/* Issues */}
        {issueGroups.length > 0 && (
          <section className="mb-8">
            <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-zinc-600">
              Issues ({review.issues.length})
            </h2>
            <div className="space-y-4">
              {issueGroups.map(({ severity, items }) => (
                <div key={severity}>
                  <p className="mb-1.5 text-xs font-semibold text-zinc-600">
                    {SEVERITY_LABELS[severity]}
                  </p>
                  <div className="space-y-2">
                    {items.map((issue, i) => (
                      <div
                        key={i}
                        className="break-inside-avoid rounded-lg border border-zinc-100 bg-zinc-50 px-4 py-3"
                      >
                        <div className="flex flex-wrap items-center gap-2 mb-1">
                          <span
                            className={`inline-flex items-center rounded-md px-1.5 py-0.5 text-xs font-medium ${SEVERITY_STYLES[severity]}`}
                          >
                            {SEVERITY_LABELS[severity]}
                          </span>
                          <span className="text-xs font-medium text-zinc-700">
                            {issue.category}
                          </span>
                        </div>
                        <p className="text-sm text-zinc-600">{issue.description}</p>
                        <ReportIssueRemediation
                          remediationActionType={issue.remediationActionType}
                          remediationAction={issue.remediationAction}
                          remediationTarget={issue.remediationTarget}
                        />
                        <IssueCodeReference codeReference={issue.codeReference} />
                        <ReportIssueEvidence evidence={issue.evidence} />
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Missing documents */}
        {review.missingDocs.length > 0 && (
          <section className="mb-8">
            <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-600">
              Missing Documentation
            </h2>
            <ul className="space-y-1">
              {review.missingDocs.map((doc, i) => (
                <li key={i} className="flex items-start gap-2 text-sm text-zinc-600">
                  <span className="mt-0.5 shrink-0 text-zinc-600">–</span>
                  {doc}
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Document coverage — computed from snapshot, time-consistent with this review */}
        <section className="mb-8">
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-zinc-600">
            Document Coverage at Review Time
          </h2>
          {snapshotArtifacts.length === 0 ? (
            <p className="text-sm text-zinc-600">No documents were attached at the time of this review.</p>
          ) : (
            <ul className="space-y-1.5">
              {profile.requiredDocuments.map((doc, i) => {
                const isCovered = coverage.covered.includes(doc);
                const isLikely = !isCovered && coverage.likelyCovered.some((lc) => lc.docLabel === doc);
                return (
                  <li key={i} className="flex items-start gap-2 text-sm">
                    <span
                      className={`mt-0.5 shrink-0 text-xs font-semibold ${
                        isCovered ? "text-green-700" : isLikely ? "text-amber-700" : "text-zinc-600"
                      }`}
                    >
                      {isCovered ? "✓" : isLikely ? "~" : "–"}
                    </span>
                    <span className={isCovered ? "text-zinc-700" : "text-zinc-600"}>{doc}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {/* Footer */}
        {rulePacksLabel && (
          <p className="mb-1 text-xs text-zinc-600">Rule packs: {rulePacksLabel}</p>
        )}
        {hasJurisdictionRuleEvidence(review.issues) && (
          <p className="mb-2 text-xs text-zinc-600">
            Sources are provided for review context; the applicable authority having jurisdiction remains authoritative.
          </p>
        )}
        <div className="border-t border-zinc-100 pt-4 text-xs text-zinc-600">
          Generated by Counterparty · {formatDateLong(generatedAt)}
        </div>
      </div>
    </div>
  );
}
