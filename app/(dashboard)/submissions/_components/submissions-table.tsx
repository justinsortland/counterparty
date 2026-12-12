"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { deleteSubmissions } from "@/lib/actions/submission";
import { buttonVariants } from "@/lib/button-variants";
import { SubmissionsTableView } from "@/components/submissions/submissions-table-view";
import type { SubmissionRow } from "@/components/submissions/submissions-table-view";
import { DeleteButton } from "./delete-button";
import { DuplicateButton } from "./duplicate-button";

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function SubmissionsTable({
  submissions,
  returnTo,
}: {
  submissions: SubmissionRow[];
  returnTo: string;
}) {
  const router = useRouter();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkDeletingIds, setBulkDeletingIds] = useState<Set<string>>(new Set());
  const isBulkDeleting = bulkDeletingIds.size > 0;
  const headerCheckboxRef = useRef<HTMLInputElement>(null);

  const allSelected = submissions.length > 0 && selectedIds.size === submissions.length;
  const someSelected = selectedIds.size > 0 && !allSelected;

  // Clear selection and bulk-deleting state when the submissions list changes
  // (filter applied, or router.refresh() completes after bulk delete). Adjusted
  // during render (rather than in an effect) so React can apply it before the
  // screen paints, avoiding an extra render pass.
  const [prevSubmissions, setPrevSubmissions] = useState(submissions);
  if (prevSubmissions !== submissions) {
    setPrevSubmissions(submissions);
    setSelectedIds(new Set());
    setBulkDeletingIds(new Set());
  }

  // Drive the indeterminate state — cannot be set via JSX prop
  useEffect(() => {
    if (headerCheckboxRef.current) {
      headerCheckboxRef.current.indeterminate = someSelected;
    }
  }, [someSelected]);

  function toggleAll() {
    setSelectedIds(allSelected ? new Set() : new Set(submissions.map((s) => s.id)));
  }

  function toggleRow(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleBulkDelete() {
    const count = selectedIds.size;
    if (
      !confirm(
        `Delete ${count} submission${count === 1 ? "" : "s"}? This cannot be undone.`
      )
    )
      return;

    // Clear immediately so the UI does not show stale selection while the
    // network round-trip and subsequent router.refresh() are in flight.
    const ids = Array.from(selectedIds);
    setSelectedIds(new Set());
    setBulkDeletingIds(new Set(ids));
    try {
      await deleteSubmissions(ids);
      router.refresh();
    } catch {
      // On error, clear deleting state so rows return to normal.
      setBulkDeletingIds(new Set());
    }
  }

  return (
    <div>
      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div className="mb-2 flex items-center gap-3 rounded-lg border border-zinc-200 bg-zinc-50 px-4 py-2.5">
          <span className="text-sm text-zinc-600">
            {selectedIds.size} selected
          </span>
          <button
            type="button"
            onClick={handleBulkDelete}
            disabled={isBulkDeleting}
            className={buttonVariants({ variant: "destructive", size: "sm" })}
          >
            {isBulkDeleting
              ? "Deleting…"
              : `Delete ${selectedIds.size} submission${selectedIds.size === 1 ? "" : "s"}`}
          </button>
          <button
            type="button"
            onClick={() => setSelectedIds(new Set())}
            className="ml-auto text-xs text-zinc-400 hover:text-zinc-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            Clear selection
          </button>
        </div>
      )}

      <SubmissionsTableView
        submissions={submissions}
        returnTo={returnTo}
        selectAllControl={
          <input
            ref={headerCheckboxRef}
            type="checkbox"
            checked={allSelected}
            onChange={toggleAll}
            className="rounded border-zinc-300 text-zinc-900 focus:ring-primary"
            aria-label="Select all"
          />
        }
        renderSelectControl={(s) => (
          <input
            type="checkbox"
            checked={selectedIds.has(s.id)}
            onChange={() => toggleRow(s.id)}
            className="rounded border-zinc-300 text-zinc-900 focus:ring-primary"
            aria-label={`Select ${s.title}`}
          />
        )}
        isSelected={(id) => selectedIds.has(id)}
        renderActions={(s) => (
          <>
            <DuplicateButton submissionId={s.id} />
            <DeleteButton submissionId={s.id} title={s.title} returnTo={returnTo} externalDeleting={bulkDeletingIds.has(s.id)} />
          </>
        )}
      />
    </div>
  );
}
