import type { Metadata } from "next";
import { SubmissionsListView } from "@/components/submissions/submissions-list-view";
import { SubmissionsTableView } from "@/components/submissions/submissions-table-view";
import { parseSubmissionFilters } from "@/lib/submissions/list-filters";
import type { RawSearchParams } from "@/lib/submissions/list-filters";
import {
  DEMO_BASE_PATH,
  demoListHref,
  listDemoSubmissions,
  nextDemoSort,
  parseDemoSort,
} from "@/lib/demo/queries";

export const metadata: Metadata = { title: "Submissions | Counterparty demo" };

export default async function DemoSubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<RawSearchParams>;
}) {
  const raw = await searchParams;
  const filters = parseSubmissionFilters(raw);
  const sort = parseDemoSort(raw);
  const rows = listDemoSubmissions(filters, sort);
  const { q, status, permitType, projectType } = filters;

  return (
    <SubmissionsListView
      isEmpty={rows.length === 0}
      hasFilters={!!(q || status || permitType || projectType)}
      hasSearchOnly={!!q && !status && !permitType && !projectType}
      basePath={DEMO_BASE_PATH}
    >
      <SubmissionsTableView
        submissions={rows}
        returnTo={demoListHref(filters, sort)}
        basePath={DEMO_BASE_PATH}
        sort={sort}
        getSortHref={(key) => demoListHref(filters, nextDemoSort(sort, key))}
      />
    </SubmissionsListView>
  );
}
