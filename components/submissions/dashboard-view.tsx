import { CircleAlert, Files, FilePenLine } from "lucide-react";
import Link from "next/link";
import { SeverityCounts, VerdictBadge } from "./badges";
import type { IssueSeverity, PermitType, ReviewVerdict, SubmissionStatus } from "@prisma/client";
import {
  formatDate,
  formatReviewCount,
  PERMIT_TYPE_LABELS,
  STATUS_LABELS,
  STATUS_STYLES,
  TD,
  TH,
  WIDE_ONLY,
} from "./presentation";

export type DashboardData = {
  activeCount: number;
  needsRevisionCount: number;
  openCriticalCount: number;
  needsAttentionSubmissions: {
    id: string;
    title: string;
    address: string;
    updatedAt: Date;
    // Newest first; only the first entry is shown
    reviews: { verdict: ReviewVerdict }[];
  }[];
  recentSubmissions: {
    id: string;
    title: string;
    permitType: PermitType;
    status: SubmissionStatus;
    updatedAt: Date;
    _count: { reviews: number };
  }[];
  recentReviews: {
    id: string;
    revisionNumber: number;
    verdict: ReviewVerdict;
    createdAt: Date;
    submission: { id: string; title: string };
    issues: { severity: IssueSeverity }[];
  }[];
};

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function StatCard({
  label,
  value,
  alert,
}: {
  label: string;
  value: number;
  alert?: "amber" | "red";
}) {
  const Icon = alert === "red" ? CircleAlert : alert === "amber" ? FilePenLine : Files;
  const valueColor =
    alert && value > 0
      ? alert === "red"
        ? "text-red-700"
        : "text-amber-700"
      : "text-zinc-900";
  return (
    <div className="rounded-lg border border-zinc-200 bg-white px-3 py-3 sm:px-5 sm:py-4">
      <div className="flex items-center justify-between">
        <p className={`text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl ${valueColor}`}>{value}</p>
        <Icon aria-hidden="true" strokeWidth={1.7} className={`hidden size-5 sm:block ${alert ? valueColor : "text-primary"}`} />
      </div>
      <p className="mt-1 text-xs font-medium text-zinc-600 sm:text-sm">{label}</p>
    </div>
  );
}

function SectionHeader({
  title,
  href,
  linkLabel,
}: {
  title: string;
  href?: string;
  linkLabel?: string;
}) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-base font-semibold tracking-tight text-zinc-900">{title}</h2>
      {href && linkLabel && (
        <Link
          href={href}
          className="tap-target text-sm font-medium text-primary hover:text-zinc-900 hover:underline underline-offset-4"
        >
          {linkLabel} →
        </Link>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// View
// ---------------------------------------------------------------------------

export function DashboardView({
  data,
  basePath = "",
  headerAction,
  emptySubmissionsAction,
}: {
  data: DashboardData;
  basePath?: string;
  headerAction?: React.ReactNode;
  emptySubmissionsAction?: React.ReactNode;
}) {
  const {
    activeCount,
    needsRevisionCount,
    openCriticalCount,
    needsAttentionSubmissions,
    recentSubmissions,
    recentReviews,
  } = data;
  const submissionsHref = `${basePath}/submissions`;

  return (
    <div className="px-4 py-6 sm:p-8">
      {/* Header */}
      <div className="mb-6 flex items-center justify-between">
        <h1 className="text-xl font-semibold tracking-tight text-[#121b32] sm:text-2xl">Dashboard</h1>
        {headerAction}
      </div>

      {/* Stat cards */}
      <div className="mb-8 grid grid-cols-3 gap-2 sm:gap-4">
        <StatCard label="Active submissions" value={activeCount} />
        <StatCard label="Needs revision" value={needsRevisionCount} alert="amber" />
        <StatCard label="Open critical issues" value={openCriticalCount} alert="red" />
      </div>

      {/* Needs Attention — only rendered when there are NEEDS_REVISION submissions */}
      {needsRevisionCount > 0 && (
        <div className="mb-8">
          <SectionHeader
            title="Needs Attention"
            href={submissionsHref}
            linkLabel="View all"
          />
          <div className="overflow-hidden rounded-lg border border-zinc-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-100 bg-zinc-50">
                  <th className={TH}>Submission</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Last updated</th>
                  <th className={TH}>Latest verdict</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 bg-white">
                {needsAttentionSubmissions.map((s) => {
                  const latestReview = s.reviews[0];
                  return (
                    <tr
                      key={s.id}
                      className="transition-colors hover:bg-zinc-50"
                    >
                      <td className={TD}>
                        <Link
                          href={`${submissionsHref}/${s.id}`}
                          className="tap-target font-medium text-zinc-900 hover:underline"
                        >
                          {s.title}
                        </Link>
                        <p className="mt-0.5 text-xs text-zinc-600">
                          {s.address}
                          <span className="lg:hidden"> · Updated {formatDate(s.updatedAt)}</span>
                        </p>
                      </td>
                      <td className={`${TD} ${WIDE_ONLY} text-zinc-600`}>
                        {formatDate(s.updatedAt)}
                      </td>
                      <td className={TD}>
                        {latestReview ? (
                          <VerdictBadge verdict={latestReview.verdict} />
                        ) : (
                          <span className="text-zinc-600">None yet</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Recent Submissions */}
      <div className="mb-8">
        <SectionHeader
          title="Recent Submissions"
          href={submissionsHref}
          linkLabel="View all"
        />
        {recentSubmissions.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-200 py-10 text-center">
            <p className="text-sm text-zinc-600">No submissions yet.</p>
            {emptySubmissionsAction}
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-zinc-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-100 bg-zinc-50">
                  <th className={TH}>Title</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Permit type</th>
                  <th className={TH}>Status</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Reviews</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Updated</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 bg-white">
                {recentSubmissions.map((s) => (
                  <tr
                    key={s.id}
                    className="transition-colors hover:bg-zinc-50"
                  >
                    <td className={TD}>
                      <Link
                        href={`${submissionsHref}/${s.id}`}
                        className="tap-target font-medium text-zinc-900 hover:underline"
                      >
                        {s.title}
                      </Link>
                      <p className="mt-0.5 text-xs text-zinc-600 lg:hidden">
                        {PERMIT_TYPE_LABELS[s.permitType]} · {formatReviewCount(s._count.reviews)} ·{" "}
                        {formatDate(s.updatedAt)}
                      </p>
                    </td>
                    <td className={`${TD} ${WIDE_ONLY}`}>
                      <span className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                        {PERMIT_TYPE_LABELS[s.permitType]}
                      </span>
                    </td>
                    <td className={TD}>
                      <span
                        className={`inline-flex items-center whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[s.status]}`}
                      >
                        {STATUS_LABELS[s.status]}
                      </span>
                    </td>
                    <td className={`${TD} ${WIDE_ONLY} text-zinc-600`}>
                      {formatReviewCount(s._count.reviews)}
                    </td>
                    <td className={`${TD} ${WIDE_ONLY} text-zinc-600`}>
                      {formatDate(s.updatedAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Recent Reviews */}
      <div>
        <SectionHeader title="Recent Reviews" />
        {recentReviews.length === 0 ? (
          <div className="rounded-lg border border-dashed border-zinc-200 py-10 text-center">
            <p className="text-sm text-zinc-600">No reviews yet.</p>
            <p className="mt-1 text-xs text-zinc-600">
              Request a review from any submission to see results here.
            </p>
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-zinc-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-zinc-100 bg-zinc-50">
                  <th className={TH}>Submission</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Revision</th>
                  <th className={TH}>Verdict</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Issues</th>
                  <th className={`${TH} ${WIDE_ONLY}`}>Date</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 bg-white">
                {recentReviews.map((r) => (
                    <tr
                      key={r.id}
                      className="transition-colors hover:bg-zinc-50"
                    >
                      <td className={TD}>
                        <Link
                          href={`${submissionsHref}/${r.submission.id}`}
                          className="tap-target font-medium text-zinc-900 hover:underline"
                        >
                          {r.submission.title}
                        </Link>
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-600 lg:hidden">
                          Revision {r.revisionNumber} · {formatDate(r.createdAt)}
                          <SeverityCounts issues={r.issues} />
                        </div>
                      </td>
                      <td className={`${TD} ${WIDE_ONLY} text-zinc-600`}>
                        {r.revisionNumber}
                      </td>
                      <td className={TD}>
                        <VerdictBadge verdict={r.verdict} />
                      </td>
                      <td className={`${TD} ${WIDE_ONLY}`}>
                        {r.issues.length === 0 ? (
                          <span className="text-zinc-600">None</span>
                        ) : (
                          <SeverityCounts issues={r.issues} />
                        )}
                      </td>
                      <td className={`${TD} ${WIDE_ONLY} text-zinc-600`}>
                        {formatDate(r.createdAt)}
                      </td>
                    </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
