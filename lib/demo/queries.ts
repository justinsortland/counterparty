import { PERMIT_TYPE_LABELS, PROJECT_TYPE_LABELS, STATUS_LABELS } from "@/components/submissions/presentation";
import type { DashboardData } from "@/components/submissions/dashboard-view";
import type {
  SubmissionRow,
  SubmissionSort,
  SubmissionSortKey,
} from "@/components/submissions/submissions-table-view";
import type { RawSearchParams, SubmissionFilters } from "@/lib/submissions/list-filters";
import { countOpenCriticalIssues } from "@/lib/submissions/open-critical-issues";
import { DEMO_SUBMISSIONS, FEATURED_SUBMISSION_ID } from "./fixtures";
import type { DemoSubmission } from "./fixtures";

export const DEMO_BASE_PATH = "/demo";

const newestFirst = (a: DemoSubmission, b: DemoSubmission) => b.updatedAt.getTime() - a.updatedAt.getTime();

export function getDemoSubmission(id: string): DemoSubmission | undefined {
  return DEMO_SUBMISSIONS.find((s) => s.id === id);
}

export function getFeaturedSubmission(): DemoSubmission {
  return getDemoSubmission(FEATURED_SUBMISSION_ID)!;
}

// Same rules and limits as the authenticated dashboard's queries.
export function getDemoDashboard(): DashboardData {
  const submissions = [...DEMO_SUBMISSIONS].sort(newestFirst);
  const needsRevision = submissions.filter((s) => s.status === "NEEDS_REVISION");
  return {
    activeCount: submissions.filter((s) => s.status !== "REVIEWED").length,
    needsRevisionCount: needsRevision.length,
    openCriticalCount: countOpenCriticalIssues(submissions),
    needsAttentionSubmissions: needsRevision.slice(0, 5),
    recentSubmissions: submissions
      .slice(0, 6)
      .map((s) => ({ ...s, _count: { reviews: s.reviews.length } })),
    recentReviews: submissions
      .flatMap((s) => s.reviews.map((r) => ({ ...r, submission: { id: s.id, title: s.title } })))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, 5),
  };
}

const DEFAULT_SORT: SubmissionSort = { key: "updated", direction: "desc" };

const COMPARATORS: Record<SubmissionSortKey, (a: DemoSubmission, b: DemoSubmission) => number> = {
  title: (a, b) => a.title.localeCompare(b.title),
  permitType: (a, b) => PERMIT_TYPE_LABELS[a.permitType].localeCompare(PERMIT_TYPE_LABELS[b.permitType]),
  projectType: (a, b) => PROJECT_TYPE_LABELS[a.projectType].localeCompare(PROJECT_TYPE_LABELS[b.projectType]),
  status: (a, b) => STATUS_LABELS[a.status].localeCompare(STATUS_LABELS[b.status]),
  reviews: (a, b) => a.reviews.length - b.reviews.length,
  updated: (a, b) => a.updatedAt.getTime() - b.updatedAt.getTime(),
};

const startsDescending = (key: SubmissionSortKey) => key === "reviews" || key === "updated";

export function parseDemoSort(raw: RawSearchParams): SubmissionSort {
  const { sort, dir } = raw;
  if (typeof sort !== "string" || !Object.hasOwn(COMPARATORS, sort)) return DEFAULT_SORT;
  const key = sort as SubmissionSortKey;
  return { key, direction: dir === "asc" || dir === "desc" ? dir : startsDescending(key) ? "desc" : "asc" };
}

export function listDemoSubmissions(filters: SubmissionFilters, sort: SubmissionSort): SubmissionRow[] {
  const q = filters.q?.toLowerCase();
  const sign = sort.direction === "asc" ? 1 : -1;
  return DEMO_SUBMISSIONS.filter(
    (s) =>
      (!q || s.title.toLowerCase().includes(q)) &&
      (!filters.status || s.status === filters.status) &&
      (!filters.permitType || s.permitType === filters.permitType) &&
      (!filters.projectType || s.projectType === filters.projectType)
  )
    .sort((a, b) => sign * COMPARATORS[sort.key](a, b) || newestFirst(a, b))
    .map((s) => ({
      id: s.id,
      title: s.title,
      address: s.address,
      permitType: s.permitType,
      projectType: s.projectType,
      status: s.status,
      updatedAt: s.updatedAt.toISOString(),
      reviewCount: s.reviews.length,
    }));
}

export function demoListHref(filters: SubmissionFilters, sort: SubmissionSort): string {
  const isDefault = sort.key === DEFAULT_SORT.key && sort.direction === DEFAULT_SORT.direction;
  const query = new URLSearchParams({
    ...filters,
    ...(!isDefault && { sort: sort.key, dir: sort.direction }),
  }).toString();
  return `${DEMO_BASE_PATH}/submissions${query ? `?${query}` : ""}`;
}

// Clicking the active column reverses it; any other column starts in its
// natural direction.
export function nextDemoSort(current: SubmissionSort, key: SubmissionSortKey): SubmissionSort {
  if (current.key === key) return { key, direction: current.direction === "asc" ? "desc" : "asc" };
  return { key, direction: startsDescending(key) ? "desc" : "asc" };
}

// Only a link back into the demo list is honored.
export function safeDemoReturnTo(raw: string | string[] | undefined): string {
  return typeof raw === "string" && /^\/demo\/submissions(\?.*)?$/.test(raw)
    ? raw
    : `${DEMO_BASE_PATH}/submissions`;
}
