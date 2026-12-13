import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { buttonVariants } from "@/lib/button-variants";
import { SubmissionForm } from "./form";
import type { PermitType, Prisma, ProjectType } from "@prisma/client";

const PERMIT_TYPE_LABELS: Record<PermitType, string> = {
  BUILDING: "Building",
  ELECTRICAL: "Electrical",
  PLUMBING: "Plumbing",
  MECHANICAL: "Mechanical (HVAC)",
  ZONING: "Zoning / Land Use",
  GRADING: "Grading / Drainage",
};

const PROJECT_TYPE_LABELS: Record<ProjectType, string> = {
  REMODEL: "Kitchen or Bath Remodel",
  ADDITION: "Room Addition",
  ADU: "ADU",
  NEW_CONSTRUCTION: "New Construction",
  DECK_PATIO: "Deck or Patio",
  FENCE_WALL: "Fence or Retaining Wall",
  POOL: "Pool or Spa",
  DEMOLITION: "Demolition",
  OTHER: "Other",
};

const SORT_OPTIONS: Record<string, Prisma.SubmissionTemplateOrderByWithRelationInput> = {
  newest: { createdAt: "desc" },
  oldest: { createdAt: "asc" },
  name:   { name: "asc" },
};

const INPUT_CLS =
  "rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-700 outline-none placeholder:text-zinc-500 focus:border-ring focus:ring-2 focus:ring-ring";

/**
 * Builds a `/submissions/new` URL from the given params, omitting falsy values
 * and omitting `sort` when it is the default ("newest").
 */
function pickerUrl(params: {
  template?: string | null;
  q?: string;
  sort?: string;
}): string {
  const sp = new URLSearchParams();
  if (params.template) sp.set("template", params.template);
  if (params.q) sp.set("q", params.q);
  if (params.sort && params.sort !== "newest") sp.set("sort", params.sort);
  const s = sp.toString();
  return `/submissions/new${s ? `?${s}` : ""}`;
}

export default async function NewSubmissionPage({
  searchParams,
}: {
  searchParams: Promise<{ template?: string; q?: string; sort?: string }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { template: templateId, q: rawQ, sort: rawSort } = await searchParams;
  const workspaceId = await bootstrapWorkspace(user.id, user.email!, user.user_metadata?.name);

  const q = rawQ?.trim() ?? "";
  const sort = rawSort && rawSort in SORT_OPTIONS ? rawSort : "newest";
  const hasFilters = !!q;

  // Fetch filtered + sorted templates for the picker chips.
  const templates = await db.submissionTemplate.findMany({
    where: {
      workspaceId,
      ...(q ? { name: { contains: q, mode: "insensitive" } } : {}),
    },
    orderBy: SORT_OPTIONS[sort],
    select: { id: true, name: true, permitType: true, projectType: true, jurisdiction: true },
  });

  // Total count so we can show the picker section even when the filter returns 0.
  const totalTemplateCount = hasFilters
    ? await db.submissionTemplate.count({ where: { workspaceId } })
    : templates.length;

  // Resolve the selected template only if a param was provided — workspace
  // ownership is enforced. Null means missing, deleted, or unauthorized.
  const selectedTemplate = templateId
    ? await db.submissionTemplate.findFirst({
        where: { id: templateId, workspaceId },
      })
    : null;

  const defaultValues = selectedTemplate
    ? {
        title: selectedTemplate.name,
        address: selectedTemplate.address,
        jurisdiction: selectedTemplate.jurisdiction,
        permitType: selectedTemplate.permitType,
        projectType: selectedTemplate.projectType,
        scopeOfWork: selectedTemplate.scopeOfWork,
        reviewContext: selectedTemplate.reviewContext,
      }
    : undefined;

  // Chips for unselected templates (selected one is rendered separately).
  const unselectedChips = templates.filter((t) => t.id !== selectedTemplate?.id);

  return (
    <div className="px-4 py-6 sm:p-8">
      <div className="mb-6">
        <Link href="/submissions" className="tap-target text-sm text-zinc-600 hover:text-zinc-900">
          ← Submissions
        </Link>
        <h1 className="mt-2 text-lg font-semibold text-zinc-900">New Submission</h1>
      </div>

      <div className="max-w-xl">
        {totalTemplateCount > 0 && (
          <div className="mb-5">
            {/* Search + sort form — hidden `template` preserves active prefill */}
            <form method="GET" className="mb-3 flex flex-wrap items-center gap-2">
              {selectedTemplate && (
                <input type="hidden" name="template" value={selectedTemplate.id} />
              )}
              <input
                aria-label="Search templates"
                name="q"
                defaultValue={q}
                placeholder="Search templates…"
                className={`${INPUT_CLS} w-44`}
              />
              <select aria-label="Sort templates" name="sort" defaultValue={sort} className={INPUT_CLS}>
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="name">Name A → Z</option>
              </select>
              <button type="submit" className={buttonVariants({ variant: "ghost", size: "sm" })}>
                Apply
              </button>
              {hasFilters && (
                <Link
                  href={pickerUrl({ template: selectedTemplate?.id, sort })}
                  className="text-xs text-zinc-600 hover:text-zinc-900"
                >
                  × Clear
                </Link>
              )}
            </form>

            {/* Template chips */}
            <p className="mb-2 text-xs text-zinc-600">Start from a template:</p>
            <div className="grid grid-cols-[auto_1fr] gap-2">
              {/* Selected chip — always shown when a template is active, even if filtered out */}
              {selectedTemplate && (
                <span className="block rounded-md bg-zinc-100 px-2.5 py-1.5">
                  <span className="flex items-start justify-between gap-3">
                    <span className="text-xs font-medium text-zinc-700">
                      {selectedTemplate.name}
                    </span>
                    <Link
                      href={pickerUrl({ q, sort })}
                      className="mt-px text-xs leading-none text-zinc-600 hover:text-zinc-900"
                      aria-label="Clear template"
                    >
                      ×
                    </Link>
                  </span>
                  <span className="mt-0.5 block text-xs text-zinc-600">
                    {PERMIT_TYPE_LABELS[selectedTemplate.permitType]} · {PROJECT_TYPE_LABELS[selectedTemplate.projectType]}{selectedTemplate.jurisdiction ? ` · ${selectedTemplate.jurisdiction}` : ""}
                  </span>
                </span>
              )}

              {unselectedChips.map((t) => (
                <Link
                  key={t.id}
                  href={pickerUrl({ template: t.id, q, sort })}
                  className="block rounded-md px-2.5 py-1.5 hover:bg-zinc-100"
                >
                  <span className="block text-xs font-medium text-zinc-700">{t.name}</span>
                  <span className="mt-0.5 block text-xs text-zinc-600">
                    {PERMIT_TYPE_LABELS[t.permitType]} · {PROJECT_TYPE_LABELS[t.projectType]}{t.jurisdiction ? ` · ${t.jurisdiction}` : ""}
                  </span>
                </Link>
              ))}

              {unselectedChips.length === 0 && !selectedTemplate && (
                <span className="text-xs text-zinc-600">
                  No templates match.{" "}
                  <Link
                    href={pickerUrl({ sort })}
                    className="text-zinc-600 hover:text-zinc-900"
                  >
                    Clear search
                  </Link>
                </span>
              )}
            </div>
          </div>
        )}

        {totalTemplateCount === 0 && (
          <p className="mb-5 text-xs text-zinc-600">
            No templates yet.{" "}
            <Link href="/submissions/templates" className="text-zinc-600 hover:text-zinc-900">
              Go to Templates →
            </Link>
          </p>
        )}

        <SubmissionForm defaultValues={defaultValues} />
      </div>
    </div>
  );
}
