import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { buttonVariants } from "@/lib/button-variants";
import { TemplatesTable } from "./_components/templates-table";
import type { Prisma } from "@prisma/client";

const SORT_OPTIONS: Record<string, Prisma.SubmissionTemplateOrderByWithRelationInput> = {
  newest: { createdAt: "desc" },
  oldest: { createdAt: "asc" },
  name:   { name: "asc" },
};

const INPUT_CLS =
  "rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-sm text-zinc-700 outline-none placeholder:text-zinc-500 focus:border-ring focus:ring-2 focus:ring-ring";

export default async function TemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; sort?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const workspaceId = await bootstrapWorkspace(user.id, user.email!, user.user_metadata?.name);
  const { q: rawQ, sort: rawSort } = await searchParams;

  const q = rawQ?.trim() ?? "";
  const sort = rawSort && rawSort in SORT_OPTIONS ? rawSort : "newest";
  const hasFilters = !!(q);

  const templates = await db.submissionTemplate.findMany({
    where: {
      workspaceId,
      ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
    },
    orderBy: SORT_OPTIONS[sort],
    select: {
      id: true,
      name: true,
      permitType: true,
      projectType: true,
      createdAt: true,
    },
  });

  const templateRows = templates.map((t) => ({ ...t, createdAt: t.createdAt.toISOString() }));

  const filterParams = new URLSearchParams({
    ...(q && { q }),
    ...(rawSort && { sort }),
  }).toString();

  const returnTo = filterParams
    ? `/submissions/templates?${filterParams}`
    : "/submissions/templates";

  // Total count for detecting "no results vs. no templates at all"
  const totalCount = hasFilters
    ? await db.submissionTemplate.count({ where: { workspaceId } })
    : templates.length;

  return (
    <div className="px-4 py-6 sm:p-8">
      <div className="mb-6 flex items-center justify-between">
        <div>
          <Link href="/submissions" className="tap-target text-sm text-zinc-600 hover:text-zinc-900">
            ← Submissions
          </Link>
          <h1 className="mt-2 text-lg font-semibold text-zinc-900">Templates</h1>
        </div>
      </div>

      {totalCount === 0 ? (
        // Truly empty — no templates in the workspace at all
        <div className="rounded-lg border border-dashed border-zinc-200 py-20 text-center">
          <p className="text-base font-semibold text-zinc-900">No templates yet</p>
          <p className="mt-2 text-sm text-zinc-600">
            Open a submission and click &ldquo;Save as template&rdquo; to create one.
          </p>
          <div className="mt-6">
            <Link href="/submissions" className={buttonVariants({ size: "sm" })}>
              Go to submissions
            </Link>
          </div>
        </div>
      ) : (
        <>
          {/* Search + sort form */}
          <form method="GET" className="mb-5 flex flex-wrap items-center gap-2">
            <input
              aria-label="Search templates"
              name="q"
              defaultValue={q}
              placeholder="Search by name…"
              className={`${INPUT_CLS} w-52`}
            />
            <select
              aria-label="Sort templates"
              name="sort"
              defaultValue={sort}
              className={INPUT_CLS}
            >
              <option value="newest">Newest</option>
              <option value="oldest">Oldest</option>
              <option value="name">Name A → Z</option>
            </select>
            <button type="submit" className={buttonVariants({ variant: "ghost", size: "sm" })}>
              Apply
            </button>
            {hasFilters && (
              <Link
                href="/submissions/templates"
                className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
              >
                × Clear
              </Link>
            )}
          </form>

          {templateRows.length === 0 ? (
            // Templates exist but none match the current search
            <div className="rounded-lg border border-zinc-200 py-16 text-center">
              <p className="text-sm font-medium text-zinc-700">
                No templates match your search.
              </p>
              <Link
                href="/submissions/templates"
                className="mt-3 inline-block text-sm text-zinc-600 hover:text-zinc-900"
              >
                Clear search
              </Link>
            </div>
          ) : (
            <TemplatesTable templates={templateRows} returnTo={returnTo} />
          )}
        </>
      )}
    </div>
  );
}
