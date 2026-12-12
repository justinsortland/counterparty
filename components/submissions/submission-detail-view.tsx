import Link from "next/link";
import type { ReviewProfile } from "@/lib/ai/review-profiles";
import { computeCoverage } from "@/lib/ai/document-coverage";
import {
  formatJurisdictionDisplay,
  formatResolutionSourceLabel,
  getJurisdictionSourceLink,
} from "@/lib/submissions/jurisdiction-display";
import { getCoastalZoneStatus } from "@/lib/geo/applicability-facts";
import type { CoastalZoneStatus } from "@/lib/geo/applicability-facts";
import type { PermitType, ProjectType, ResolutionStatus, SubmissionStatus } from "@prisma/client";
import {
  formatBytes,
  formatDate,
  PERMIT_TYPE_LABELS,
  PROJECT_TYPE_LABELS,
  STATUS_LABELS,
  STATUS_STYLES,
} from "./presentation";
import { EarlierReview, LatestReview } from "./review-card";
import type { ReviewRecord } from "./review-card";
import type { ApplicabilityFactData } from "./types";

export type SubmissionDetailData = {
  id: string;
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  scopeOfWork: string;
  reviewContext: string | null;
  status: SubmissionStatus;
  resolvedJurisdictionId: string | null;
  resolutionStatus: ResolutionStatus;
  resolutionSource: string | null;
  createdAt: Date;
  updatedAt: Date;
  applicabilityFacts: ApplicabilityFactData[];
  // Newest first
  reviews: ReviewRecord[];
};

export type AttachmentData = {
  id: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  documentLabel: string | null;
  // Null renders the file name as plain text
  href: string | null;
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
    <div className="flex flex-col gap-x-4 gap-y-0.5 py-3 border-b border-zinc-100 last:border-0 sm:flex-row xl:flex-col">
      <span className="w-40 shrink-0 text-sm text-zinc-600">{label}</span>
      <span className="min-w-0 break-words text-sm text-zinc-900">{children}</span>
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
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-600">
          {title}
        </h2>
      </div>
      <div className="px-5">{children}</div>
    </div>
  );
}

// Same frame as Section, for reference material that can stay closed. `summary`
// is readable while closed, so the reader knows whether opening it is worthwhile.
function CollapsibleSection({
  title,
  summary,
  open,
  children,
}: {
  title: string;
  summary: string;
  open: boolean;
  children: React.ReactNode;
}) {
  return (
    <details open={open} className="group rounded-lg border border-zinc-200 bg-white">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-5 py-3.5 hover:bg-zinc-50">
        <div className="min-w-0 flex-1">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-600">{title}</h2>
          <p className="mt-0.5 text-sm text-zinc-700 group-open:hidden">{summary}</p>
        </div>
        <span aria-hidden="true" className="inline-block shrink-0 text-zinc-600 transition-transform group-open:rotate-90">
          ›
        </span>
      </summary>
      <div className="border-t border-zinc-100 px-5">{children}</div>
    </details>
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
  notice,
  confirmAction,
}: {
  resolvedJurisdictionId: string | null;
  resolutionStatus: ResolutionStatus;
  resolutionSource: string | null;
  notice?: React.ReactNode;
  confirmAction?: React.ReactNode;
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
      value = <span className="text-zinc-600">Not resolved</span>;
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
      value = <span className="text-zinc-600">Needs confirmation</span>;
      helper =
        "Counterparty could not uniquely determine the local permitting authority for this address.";
      break;
    case "UNKNOWN":
      value = <span className="text-zinc-600">Not resolved</span>;
      break;
  }

  return (
    <>
      {notice}
      <DetailRow label={rowLabel}>{value}</DetailRow>
      <div className="py-3 border-b border-zinc-100 last:border-0">
        {helper && <p className="text-xs text-zinc-600">{helper}</p>}
        {showLocalCoverageNote && (
          <p className="mt-1 text-xs text-zinc-600">
            Jurisdiction resolution identifies the permitting authority; local rule coverage may vary.
          </p>
        )}
        {showConfirm && confirmAction}
        {sourceLink && (
          <p className="mt-1 text-xs text-zinc-600">
            Authority source
            <span className="mx-1 text-zinc-600">·</span>
            <a
              href={sourceLink.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="underline underline-offset-2 hover:text-zinc-900"
            >
              {sourceLink.sourceName}
            </a>
          </p>
        )}
        <p className="mt-1.5 text-xs text-zinc-600">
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
        <p className="text-xs text-zinc-600">
          Coastal Zone status is a screening result used for rule applicability; boundary-edge cases may
          require authority review.
        </p>
        {status !== "UNKNOWN" && (
          <p className="mt-1 text-xs text-zinc-600">Source: California Coastal Commission boundary data</p>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

// Every mutation control is supplied by the caller. Omitting a slot removes
// that control (and its wrapper) from the page.
export function SubmissionDetailView({
  submission,
  attachments,
  profile,
  backUrl,
  basePath = "",
  leadingActions,
  trailingActions,
  jurisdictionDetail,
  jurisdictionNotice,
  confirmAuthorityAction,
  attachmentControls,
  renderAttachmentActions,
  reviewControls,
  reviewNotice,
}: {
  submission: SubmissionDetailData;
  attachments: AttachmentData[];
  profile: ReviewProfile;
  backUrl: string;
  basePath?: string;
  leadingActions?: React.ReactNode;
  trailingActions?: React.ReactNode;
  // Replaces the permitting authority and Coastal Zone rows
  jurisdictionDetail?: React.ReactNode;
  jurisdictionNotice?: React.ReactNode;
  confirmAuthorityAction?: React.ReactNode;
  attachmentControls?: React.ReactNode;
  renderAttachmentActions?: (attachment: AttachmentData) => React.ReactNode;
  reviewControls?: React.ReactNode;
  reviewNotice?: React.ReactNode;
}) {
  const submissionHref = `${basePath}/submissions/${submission.id}`;
  const coverage = computeCoverage(profile.requiredDocuments, attachments);
  const [latestReview, ...earlierReviews] = submission.reviews;
  // Never hide an error or a pending confirmation inside a closed section
  const needsJurisdictionAttention =
    !!jurisdictionNotice ||
    formatJurisdictionDisplay(submission.resolvedJurisdictionId, submission.resolutionStatus).status ===
      "LOCAL_SUGGESTED";

  // Reference material once there is a review to read; until then it's the main content.
  const projectInformation = (
    <CollapsibleSection
      title="Project information"
      summary={`${PROJECT_TYPE_LABELS[submission.projectType]} · ${submission.jurisdiction}`}
      open={!latestReview || needsJurisdictionAttention}
    >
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
      {jurisdictionDetail ?? (
        <>
          <JurisdictionResolutionDetail
            resolvedJurisdictionId={submission.resolvedJurisdictionId}
            resolutionStatus={submission.resolutionStatus}
            resolutionSource={submission.resolutionSource}
            notice={jurisdictionNotice}
            confirmAction={confirmAuthorityAction}
          />
          <CoastalZoneDetail facts={submission.applicabilityFacts} />
        </>
      )}
    </CollapsibleSection>
  );

  return (
    <div className="px-4 py-6 sm:p-8">
      {/* Header */}
      <div className="mb-6">
        <Link
          href={backUrl}
          className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
        >
          ← Submissions
        </Link>
        <div className="mt-2 flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className="text-xl font-semibold text-zinc-900">
                {submission.title}
              </h1>
              <span
                className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[submission.status]}`}
              >
                {STATUS_LABELS[submission.status]}
              </span>
            </div>
            <p className="mt-1 text-sm text-zinc-600">{submission.address}</p>
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {leadingActions}
            {submission.reviews.length > 0 && (
              <Link
                href={`${submissionHref}/report`}
                className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
              >
                Print report
              </Link>
            )}
            {submission.reviews.length >= 2 && (
              <Link
                href={`${submissionHref}/compare`}
                className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
              >
                Compare revisions
              </Link>
            )}
            {trailingActions}
          </div>
        </div>
      </div>

      <div className="grid max-w-6xl items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <Section title="Latest review">
            {reviewControls && (
              <div className="py-4 border-b border-zinc-100">{reviewControls}</div>
            )}
            {reviewNotice}
            {latestReview ? (
              <LatestReview
                review={latestReview}
                previousReview={earlierReviews[0]}
                submissionHref={submissionHref}
              />
            ) : (
              <div className="py-8 text-center">
                <p className="text-sm text-zinc-600">No reviews yet.</p>
                {reviewControls && (
                  <p className="mt-1 text-xs text-zinc-600">
                    Request a review above to get AI feedback on your submission.
                  </p>
                )}
              </div>
            )}
          </Section>

          {!latestReview && projectInformation}

          {earlierReviews.length > 0 && (
            <Section title="Earlier reviews">
              {earlierReviews.length >= 2 && (
                <div className="py-3 border-b border-zinc-100">
                  <Link
                    href={`${submissionHref}/compare?from=${earlierReviews[earlierReviews.length - 1].revisionNumber}&to=${latestReview.revisionNumber}`}
                    className="tap-target text-sm text-zinc-600 underline-offset-4 hover:text-zinc-900 hover:underline"
                  >
                    Compare revision {earlierReviews[earlierReviews.length - 1].revisionNumber} with
                    revision {latestReview.revisionNumber}
                  </Link>
                </div>
              )}
              {earlierReviews.map((review, i) => (
                <EarlierReview
                  key={review.id}
                  review={review}
                  submissionHref={submissionHref}
                  nextRevisionNumber={submission.reviews[i].revisionNumber}
                />
              ))}
            </Section>
          )}
        </div>

        <div className="flex min-w-0 flex-col gap-6">
          <Section title="Attachments">
            {attachmentControls && (
              <div className="py-4 border-b border-zinc-100">{attachmentControls}</div>
            )}

            {attachments.length === 0 ? (
              <div className="py-8 text-center">
                <p className="text-sm text-zinc-600">No files attached yet.</p>
              </div>
            ) : (
              <ul className="divide-y divide-zinc-100">
                {attachments.map((a) => (
                  <li key={a.id} className="flex flex-wrap items-start gap-x-3 gap-y-2 py-3">
                    <div className="min-w-48 flex-1">
                      {a.href ? (
                        <a
                          href={a.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="break-words text-sm font-medium text-zinc-900 hover:text-zinc-900"
                        >
                          {a.fileName}
                        </a>
                      ) : (
                        <span className="break-words text-sm font-medium text-zinc-900">
                          {a.fileName}
                        </span>
                      )}
                      <p className="mt-0.5 text-xs text-zinc-600">
                        {formatBytes(a.sizeBytes)}
                      </p>
                    </div>
                    {renderAttachmentActions?.(a)}
                  </li>
                ))}
              </ul>
            )}
          </Section>

          <CollapsibleSection
            title="Expected documents"
            summary={`${coverage.covered.length} of ${profile.requiredDocuments.length} matched to an attached file`}
            open={!latestReview}
          >
            <div className="py-4">
              <p className="mb-3 text-xs text-zinc-600">{profile.displayName}</p>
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
                            ? "text-green-700"
                            : isLikelyCovered
                            ? "text-amber-700"
                            : "text-zinc-600"
                        }`}
                      >
                        {isCovered ? "✓" : isLikelyCovered ? "~" : "–"}
                      </span>
                      <span className={isCovered ? "text-zinc-700" : "text-zinc-600"}>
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
                  <p className="mb-1.5 text-xs font-medium text-zinc-600">
                    Likely covered by attached bundle
                  </p>
                  <ul className="space-y-1">
                    {coverage.likelyCovered
                      .filter((lc) => !profile.requiredDocuments.includes(lc.docLabel))
                      .map((lc, i) => (
                        <li key={i} className="flex items-start gap-2 text-sm">
                          <span className="mt-0.5 shrink-0 text-xs font-semibold text-amber-700">
                            ~
                          </span>
                          <span className="text-zinc-600">
                            {lc.docLabel}
                            <span className="ml-1 text-xs text-zinc-600">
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
              <p className="text-xs text-zinc-600">
                Typical requirements. Confirm with your jurisdiction. Mark
                uploaded files with a document type to track coverage.
              </p>
            </div>
          </CollapsibleSection>

          {latestReview && projectInformation}
        </div>
      </div>
    </div>
  );
}
