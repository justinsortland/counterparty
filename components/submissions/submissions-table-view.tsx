import Link from "next/link";
import type { PermitType, ProjectType, SubmissionStatus } from "@prisma/client";
import {
  formatDate,
  formatReviewCount,
  PERMIT_TYPE_LABELS,
  PROJECT_TYPE_LABELS,
  STATUS_LABELS,
  STATUS_STYLES,
  TD,
  TH,
  WIDE_ONLY,
} from "./presentation";

export type SubmissionRow = {
  id: string;
  title: string;
  address: string;
  permitType: PermitType;
  projectType: ProjectType;
  status: SubmissionStatus;
  updatedAt: string; // ISO string — serialized from server component
  reviewCount: number;
};

export type SubmissionSortKey = "title" | "permitType" | "projectType" | "status" | "reviews" | "updated";

export type SubmissionSort = {
  key: SubmissionSortKey;
  direction: "asc" | "desc";
};

const COLUMNS: { key: SubmissionSortKey; label: string; wideOnly?: boolean }[] = [
  { key: "title", label: "Title" },
  { key: "permitType", label: "Permit Type", wideOnly: true },
  { key: "projectType", label: "Project Type", wideOnly: true },
  { key: "status", label: "Status" },
  { key: "reviews", label: "Reviews", wideOnly: true },
  { key: "updated", label: "Updated", wideOnly: true },
];

function SortableHeader({
  label,
  direction,
  href,
  className,
}: {
  className: string;
  label: string;
  direction: "asc" | "desc" | null;
  href: string;
}) {
  return (
    <th
      className={className}
      aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}
    >
      <Link
        href={href}
        scroll={false}
        className="tap-target inline-flex items-center gap-1 rounded-sm hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {label}
        <span aria-hidden="true" className={direction ? "text-zinc-700" : "text-zinc-600"}>
          {direction === "asc" ? "↑" : direction === "desc" ? "↓" : "↕"}
        </span>
      </Link>
    </th>
  );
}

// Sorting, selection and row actions are optional; headers are plain text and the
// extra columns are omitted when the caller doesn't supply them.
export function SubmissionsTableView({
  submissions,
  returnTo,
  basePath = "",
  sort,
  getSortHref,
  selectAllControl,
  renderSelectControl,
  isSelected,
  renderActions,
}: {
  submissions: SubmissionRow[];
  returnTo: string;
  basePath?: string;
  sort?: SubmissionSort;
  getSortHref?: (key: SubmissionSortKey) => string;
  selectAllControl?: React.ReactNode;
  renderSelectControl?: (submission: SubmissionRow) => React.ReactNode;
  isSelected?: (id: string) => boolean;
  renderActions?: (submission: SubmissionRow) => React.ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-zinc-200">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-zinc-100 bg-zinc-50">
            {selectAllControl && <th className="px-4 py-2.5 w-8">{selectAllControl}</th>}
            {COLUMNS.map(({ key, label, wideOnly }) => {
              const className = wideOnly ? `${TH} ${WIDE_ONLY}` : TH;
              return getSortHref ? (
                <SortableHeader
                  key={key}
                  className={className}
                  label={label}
                  direction={sort?.key === key ? sort.direction : null}
                  href={getSortHref(key)}
                />
              ) : (
                <th key={key} className={className}>{label}</th>
              );
            })}
            {renderActions && (
              <th className={`${TH} ${WIDE_ONLY} w-px`}><span className="sr-only">Actions</span></th>
            )}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 bg-white">
          {submissions.map((s) => (
            <tr
              key={s.id}
              className={`transition-colors ${
                isSelected?.(s.id)
                  ? "bg-primary/5 hover:bg-primary/8"
                  : "hover:bg-zinc-50"
              }`}
            >
              {renderSelectControl && <td className="px-4 py-3 w-8">{renderSelectControl(s)}</td>}
              <td className={TD}>
                <Link
                  href={`${basePath}/submissions/${s.id}?returnTo=${encodeURIComponent(returnTo)}`}
                  className="tap-target font-semibold text-zinc-900 hover:underline"
                >
                  {s.title}
                </Link>
                <p className="mt-1 text-xs text-zinc-600">{s.address}</p>
                <p className="mt-1 text-xs text-zinc-600 lg:hidden">
                  {PERMIT_TYPE_LABELS[s.permitType]} · {PROJECT_TYPE_LABELS[s.projectType]} ·{" "}
                  {formatReviewCount(s.reviewCount)} · {formatDate(new Date(s.updatedAt))}
                </p>
                {renderActions && (
                  <div className="mt-2 flex items-center gap-5 lg:hidden">{renderActions(s)}</div>
                )}
              </td>
              <td className={`${TD} ${WIDE_ONLY}`}>
                <span className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                  {PERMIT_TYPE_LABELS[s.permitType]}
                </span>
              </td>
              <td className={`${TD} ${WIDE_ONLY}`}>
                <span className="text-zinc-600">
                  {PROJECT_TYPE_LABELS[s.projectType]}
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
                {formatReviewCount(s.reviewCount)}
              </td>
              <td className={`${TD} ${WIDE_ONLY} text-zinc-600`}>
                {formatDate(new Date(s.updatedAt))}
              </td>
              {renderActions && (
                <td className={`${TD} ${WIDE_ONLY} whitespace-nowrap`}>
                  <div className="flex items-center justify-end gap-3">{renderActions(s)}</div>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
