// ---------------------------------------------------------------------------
// Best-effort jurisdiction-resolution enrichment for an already-persisted
// Submission (Commit 2). Called AFTER a create or address-changed edit has
// already succeeded — never part of the primary save's transaction/success
// path. A Census outage, timeout, malformed response, or no-match result
// must never surface as a submission-save failure: this function never
// throws.
//
// Stale-write / race protection: the write is guarded by
// `where: { id: submissionId, address }`, where `address` is the exact
// address value that was actually resolved. If the submission's address has
// changed since resolution started (e.g. a newer edit landed while a slow
// Census request for the OLD address was still in flight), zero rows match
// and the stale result is silently discarded — it can never overwrite the
// newer address's resolution state. No versioning column, no locking.
// ---------------------------------------------------------------------------

import { db } from "@/lib/db";
import { resolveSubmissionJurisdiction } from "@/lib/geo/resolve-submission-jurisdiction";

export type ApplySubmissionJurisdictionResolutionParams = {
  submissionId: string;
  address: string;
};

export async function applySubmissionJurisdictionResolution(
  params: ApplySubmissionJurisdictionResolutionParams
): Promise<void> {
  const { submissionId, address } = params;

  let outcome;
  try {
    outcome = await resolveSubmissionJurisdiction(address);
  } catch {
    // Defensive — resolveSubmissionJurisdiction()/resolveGeographyFromAddress()
    // already degrade provider failures to a value rather than throwing, but
    // this call must never be allowed to propagate a failure regardless.
    return;
  }

  try {
    await db.submission.updateMany({
      where: { id: submissionId, address },
      data: {
        resolvedJurisdictionId: outcome.resolvedJurisdictionId,
        resolutionStatus: outcome.resolutionStatus,
        resolutionSource: outcome.resolutionSource,
      },
    });
  } catch {
    // Best-effort enrichment only — a failure to persist the resolution
    // outcome must never surface as a submission-save failure.
  }
}
