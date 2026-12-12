import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceId } from "@/lib/workspace";
import { db } from "@/lib/db";
import { buttonVariants } from "@/lib/button-variants";
import { SubmissionsListView } from "@/components/submissions/submissions-list-view";
import { SubmissionsTable } from "./_components/submissions-table";
import type { PermitType, ProjectType, SubmissionStatus } from "@prisma/client";

// ---------------------------------------------------------------------------
// Validation sets (keeps Prisma types sound; unknown URL values are ignored)
// ---------------------------------------------------------------------------

const VALID_STATUSES = new Set<string>(["DRAFT", "REVIEWED", "NEEDS_REVISION"]);
const VALID_PERMIT_TYPES = new Set<string>(["BUILDING", "ELECTRICAL", "PLUMBING", "MECHANICAL", "ZONING", "GRADING"]);
const VALID_PROJECT_TYPES = new Set<string>(["REMODEL", "ADDITION", "ADU", "NEW_CONSTRUCTION", "DECK_PATIO", "FENCE_WALL", "POOL", "DEMOLITION", "OTHER"]);

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

interface SubmissionFilters {
  q?: string;
  status?: SubmissionStatus;
  permitType?: PermitType;
  projectType?: ProjectType;
}

async function getSubmissions(workspaceId: string, filters: SubmissionFilters = {}) {
  const { q, status, permitType, projectType } = filters;
  return db.submission.findMany({
    where: {
      workspaceId,
      ...(q && { title: { contains: q, mode: "insensitive" } }),
      ...(status && { status }),
      ...(permitType && { permitType }),
      ...(projectType && { projectType }),
    },
    orderBy: { updatedAt: "desc" },
    select: {
      id: true,
      title: true,
      address: true,
      permitType: true,
      projectType: true,
      status: true,
      updatedAt: true,
      _count: { select: { reviews: true } },
    },
  });
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function SubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    status?: string;
    permitType?: string;
    projectType?: string;
  }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const workspaceId = await getWorkspaceId(user.id);

  const { q: rawQ, status: rawStatus, permitType: rawPermit, projectType: rawProject } =
    await searchParams;

  const q = rawQ?.trim() || undefined;
  const status = VALID_STATUSES.has(rawStatus ?? "")
    ? (rawStatus as SubmissionStatus)
    : undefined;
  const permitType = VALID_PERMIT_TYPES.has(rawPermit ?? "")
    ? (rawPermit as PermitType)
    : undefined;
  const projectType = VALID_PROJECT_TYPES.has(rawProject ?? "")
    ? (rawProject as ProjectType)
    : undefined;

  const hasFilters = !!(q || status || permitType || projectType);
  const hasSearchOnly = !!q && !status && !permitType && !projectType;

  const submissions = await getSubmissions(workspaceId, { q, status, permitType, projectType });

  // Serialize dates — Date objects become ISO strings when crossing the
  // server → client component boundary.
  const rows = submissions.map((s) => ({
    ...s,
    updatedAt: s.updatedAt.toISOString(),
    reviewCount: s._count.reviews,
  }));

  // Build returnTo so per-row delete redirects back to the filtered list
  const filterParams = new URLSearchParams({
    ...(q && { q }),
    ...(status && { status }),
    ...(permitType && { permitType }),
    ...(projectType && { projectType }),
  }).toString();
  const returnTo = filterParams ? `/submissions?${filterParams}` : "/submissions";

  return (
    <SubmissionsListView
      isEmpty={submissions.length === 0}
      hasFilters={hasFilters}
      hasSearchOnly={hasSearchOnly}
      headerActions={
        <>
          <Link
            href="/submissions/templates"
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Templates
          </Link>
          <Link
            href="/submissions/new"
            className={buttonVariants({ size: "sm" })}
          >
            + New Submission
          </Link>
        </>
      }
      emptyAction={
        <Link
          href="/submissions/new"
          className={buttonVariants({ size: "sm" })}
        >
          + New Submission
        </Link>
      }
    >
      <SubmissionsTable submissions={rows} returnTo={returnTo} />
    </SubmissionsListView>
  );
}
