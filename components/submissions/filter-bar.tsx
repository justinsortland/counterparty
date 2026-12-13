"use client";

import Link from "next/link";
import { useRouter, useSearchParams, usePathname } from "next/navigation";

const INPUT_CLS =
  "w-full rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-base sm:w-auto sm:text-sm pointer-coarse:min-h-11 text-zinc-700 outline-none placeholder:text-zinc-500 focus:border-ring focus:ring-2 focus:ring-ring";

export function FilterBar({ clearHref }: { clearHref: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const q = searchParams.get("q") ?? "";
  const status = searchParams.get("status") ?? "";
  const permitType = searchParams.get("permitType") ?? "";
  const projectType = searchParams.get("projectType") ?? "";

  const hasFilters = !!(q || status || permitType || projectType);

  function applyUpdate(updates: Record<string, string>) {
    const params = new URLSearchParams(searchParams.toString());
    for (const [key, value] of Object.entries(updates)) {
      if (value) params.set(key, value);
      else params.delete(key);
    }
    const qs = params.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname);
  }

  return (
    <div className="mb-5 grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
      <form
        role="search"
        className="col-span-2"
        onSubmit={(e) => {
          e.preventDefault();
          const fd = new FormData(e.currentTarget);
          applyUpdate({ q: ((fd.get("q") as string) ?? "").trim() });
        }}
      >
        <input
          key={q}
          name="q"
          defaultValue={q}
          aria-label="Search by title"
          placeholder="Search by title…"
          className={`${INPUT_CLS} sm:w-52`}
        />
      </form>

      <select
        aria-label="Filter by status"
        value={status}
        onChange={(e) => applyUpdate({ status: e.target.value })}
        className={INPUT_CLS}
      >
        <option value="">All statuses</option>
        <option value="DRAFT">Draft</option>
        <option value="REVIEWED">Reviewed</option>
        <option value="NEEDS_REVISION">Needs Revision</option>
      </select>

      <select
        aria-label="Filter by permit type"
        value={permitType}
        onChange={(e) => applyUpdate({ permitType: e.target.value })}
        className={INPUT_CLS}
      >
        <option value="">All permit types</option>
        <option value="BUILDING">Building</option>
        <option value="ELECTRICAL">Electrical</option>
        <option value="PLUMBING">Plumbing</option>
        <option value="MECHANICAL">Mechanical (HVAC)</option>
        <option value="ZONING">Zoning / Land Use</option>
        <option value="GRADING">Grading / Drainage</option>
      </select>

      <select
        aria-label="Filter by project type"
        value={projectType}
        onChange={(e) => applyUpdate({ projectType: e.target.value })}
        className={INPUT_CLS}
      >
        <option value="">All project types</option>
        <option value="REMODEL">Kitchen or Bath Remodel</option>
        <option value="ADDITION">Room Addition</option>
        <option value="ADU">ADU</option>
        <option value="NEW_CONSTRUCTION">New Construction</option>
        <option value="DECK_PATIO">Deck or Patio</option>
        <option value="FENCE_WALL">Fence or Retaining Wall</option>
        <option value="POOL">Pool or Spa</option>
        <option value="DEMOLITION">Demolition</option>
        <option value="OTHER">Other</option>
      </select>

      {hasFilters && (
        <Link href={clearHref} className="tap-target text-sm text-zinc-600 hover:text-zinc-900">
          Clear filters
        </Link>
      )}
    </div>
  );
}
