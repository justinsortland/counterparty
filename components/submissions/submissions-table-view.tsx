import Link from "next/link";
import type { PermitType, ProjectType, SubmissionStatus } from "@prisma/client";
import {
  formatDate,
  PERMIT_TYPE_LABELS,
  PROJECT_TYPE_LABELS,
  STATUS_LABELS,
  STATUS_STYLES,
  TD,
  TH,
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

const COLUMNS: { key: SubmissionSortKey; label: string }[] = [
  { key: "title", label: "Title" },
  { key: "permitType", label: "Permit Type" },
  { key: "projectType", label: "Project Type" },
  { key: "status", label: "Status" },
  { key: "reviews", label: "Reviews" },
  { key: "updated", label: "Updated" },
];

function SortableHeader({
  label,
  direction,
  href,
}: {
  label: string;
  direction: "asc" | "desc" | null;
  href: string;
}) {
  return (
    <th
      className={TH}
      aria-sort={direction === "asc" ? "ascending" : direction === "desc" ? "descending" : undefined}
    >
      <Link
        href={href}
        scroll={false}
        className="inline-flex items-center gap-1 rounded-sm hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        {label}
        <span aria-hidden="true" className={direction ? "text-zinc-700" : "text-zinc-400"}>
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
            {COLUMNS.map(({ key, label }) =>
              getSortHref ? (
                <SortableHeader
                  key={key}
                  label={label}
                  direction={sort?.key === key ? sort.direction : null}
                  href={getSortHref(key)}
                />
              ) : (
                <th key={key} className={TH}>{label}</th>
              )
            )}
            {renderActions && (
              <th className={`${TH} w-px`}><span className="sr-only">Actions</span></th>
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
                  className="font-semibold text-zinc-900 hover:text-zinc-600"
                >
                  {s.title}
                </Link>
                <p className="mt-1 text-xs text-zinc-500">{s.address}</p>
              </td>
              <td className={TD}>
                <span className="inline-flex items-center rounded-md bg-zinc-100 px-2 py-0.5 text-xs text-zinc-600">
                  {PERMIT_TYPE_LABELS[s.permitType]}
                </span>
              </td>
              <td className={TD}>
                <span className="text-zinc-500">
                  {PROJECT_TYPE_LABELS[s.projectType]}
                </span>
              </td>
              <td className={TD}>
                <span
                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${STATUS_STYLES[s.status]}`}
                >
                  {STATUS_LABELS[s.status]}
                </span>
              </td>
              <td className={`${TD} text-zinc-500`}>
                {s.reviewCount === 0
                  ? "No reviews"
                  : s.reviewCount === 1
                  ? "1 review"
                  : `${s.reviewCount} reviews`}
              </td>
              <td className={`${TD} text-zinc-400`}>
                {formatDate(new Date(s.updatedAt))}
              </td>
              {renderActions && (
                <td className={`${TD} whitespace-nowrap`}>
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
