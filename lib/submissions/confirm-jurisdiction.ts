// ---------------------------------------------------------------------------
// User confirmation of a Submission's currently-resolved local AHJ candidate
// (Commit 3). Confirms ONLY the server-selected current candidate — the
// caller never supplies a trusted JurisdictionId to write; this module reads
// the submission's own persisted resolvedJurisdictionId and, if it is safe
// to confirm, transitions resolutionStatus RESOLVED -> USER_CONFIRMED in
// place. Never calls Census, never changes the address, never changes
// resolvedJurisdictionId itself.
//
// Workspace authorization is enforced by the initial scoped read
// (`where: { id, workspaceId }`) — a submissionId belonging to a different
// workspace is indistinguishable from a nonexistent one (NOT_FOUND).
//
// Stale-state / race protection mirrors the guarded-updateMany pattern
// already established in lib/submissions/apply-jurisdiction-resolution.ts:
// the write only applies if the row's CURRENT address, resolvedJurisdictionId,
// and resolutionStatus still match what was just read. If the submission's
// address changed (or a newer resolution/confirmation already landed)
// between the read and the write, zero rows match and the stale attempt is
// discarded (STALE) rather than overwriting newer state.
// ---------------------------------------------------------------------------

import { db } from "@/lib/db";
// Relative import (not "@/...") for the same reason as
// lib/submissions/jurisdiction-display.ts — this repo's vitest setup has no
// alias resolution, and this module's real (unmocked) confirmability check
// against AHJ_MAPPINGS is exercised directly by its tests.
import { isConfirmableLocalJurisdiction } from "../geo/mappings";

export type ConfirmJurisdictionParams = {
  submissionId: string;
  workspaceId: string;
};

export type ConfirmJurisdictionResult =
  | { status: "CONFIRMED" }
  | { status: "NOT_FOUND" }
  | { status: "NOT_CONFIRMABLE" }
  | { status: "STALE" };

export async function confirmSubmissionJurisdiction(
  params: ConfirmJurisdictionParams
): Promise<ConfirmJurisdictionResult> {
  const { submissionId, workspaceId } = params;

  const submission = await db.submission.findFirst({
    where: { id: submissionId, workspaceId },
    select: { id: true, address: true, resolvedJurisdictionId: true, resolutionStatus: true },
  });
  if (!submission) return { status: "NOT_FOUND" };

  const { address, resolvedJurisdictionId, resolutionStatus } = submission;

  // Only a RESOLVED, currently-mapped local candidate is confirmable — never
  // a state-only identity (e.g. "us-ca"), never UNRESOLVED/AMBIGUOUS, never
  // an already-USER_CONFIRMED row (no duplicate/unsafe re-transition), and
  // never an arbitrary/unknown id.
  if (
    resolutionStatus !== "RESOLVED" ||
    !resolvedJurisdictionId ||
    !isConfirmableLocalJurisdiction(resolvedJurisdictionId)
  ) {
    return { status: "NOT_CONFIRMABLE" };
  }

  const { count } = await db.submission.updateMany({
    where: {
      id: submissionId,
      workspaceId,
      address,
      resolvedJurisdictionId,
      resolutionStatus: "RESOLVED",
    },
    data: {
      resolutionStatus: "USER_CONFIRMED",
      resolutionSource: "user-confirmed",
    },
  });

  return count > 0 ? { status: "CONFIRMED" } : { status: "STALE" };
}
