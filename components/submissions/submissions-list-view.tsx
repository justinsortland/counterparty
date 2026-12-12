import Link from "next/link";
import { FilterBar } from "./filter-bar";

// `children` is the submissions table, rendered when `isEmpty` is false.
export function SubmissionsListView({
  isEmpty,
  hasFilters,
  hasSearchOnly,
  basePath = "",
  headerActions,
  emptyAction,
  children,
}: {
  isEmpty: boolean;
  hasFilters: boolean;
  hasSearchOnly: boolean;
  basePath?: string;
  headerActions?: React.ReactNode;
  emptyAction?: React.ReactNode;
  children: React.ReactNode;
}) {
  const submissionsHref = `${basePath}/submissions`;

  return (
    <div className="px-4 py-6 sm:p-8">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-zinc-900">Submissions</h1>
        <div className="flex items-center gap-2">
          {headerActions}
        </div>
      </div>

      <FilterBar clearHref={submissionsHref} />

      {isEmpty ? (
        hasFilters ? (
          <div className="rounded-lg border border-zinc-200 py-16 text-center">
            <p className="text-sm font-medium text-zinc-700">
              {hasSearchOnly ? "No submissions match your search." : "No submissions match your filters."}
            </p>
            <Link
              href={submissionsHref}
              className="mt-3 inline-block text-sm text-zinc-600 hover:text-zinc-900"
            >
              {hasSearchOnly ? "Clear search" : "Clear filters"}
            </Link>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-zinc-200 py-20 text-center">
            <p className="text-base font-semibold text-zinc-900">No submissions yet</p>
            <p className="mt-2 text-sm text-zinc-600">
              Create your first permit submission to get an AI review.
            </p>
            {emptyAction && <div className="mt-6">{emptyAction}</div>}
          </div>
        )
      ) : (
        children
      )}
    </div>
  );
}
