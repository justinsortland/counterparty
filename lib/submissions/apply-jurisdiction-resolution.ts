// ---------------------------------------------------------------------------
// Best-effort jurisdiction-resolution + Coastal Zone applicability-fact
// enrichment for an already-persisted Submission (Commit 2, extended in the
// Coastal Zone gating commit). Called AFTER a create or address-changed edit
// has already succeeded — never part of the primary save's
// transaction/success path. A Census/GIS outage, timeout, malformed
// response, or no-match result must never surface as a submission-save
// failure: this function never throws.
//
// Two independent stale-write / race guards, both keyed on the exact address
// value that was actually resolved (`address`):
//   - resolvedJurisdictionId/resolutionStatus/resolutionSource live directly
//     on Submission, so the guard is the existing
//     `updateMany({ where: { id, address } })` — zero rows match, and the
//     write is silently discarded, if the row's address has since changed.
//   - the coastal-zone fact lives in a CHILD table
//     (SubmissionApplicabilityFact), which has no address column to guard an
//     updateMany against directly. Instead, re-read the submission's CURRENT
//     address inside a short transaction and only upsert the fact if it
//     still matches — see persistCoastalZoneFact() below. Either way, a slow
//     result for address A can never persist after the Submission has
//     already moved on to address B; it is silently discarded instead. No
//     versioning column, no locking.
// ---------------------------------------------------------------------------

import { db } from "@/lib/db";
import type { Prisma } from "@prisma/client";
import { resolveSubmissionJurisdiction } from "@/lib/geo/resolve-submission-jurisdiction";
import type { SubmissionResolutionOutcome } from "@/lib/geo/resolve-submission-jurisdiction";

export type ApplySubmissionJurisdictionResolutionParams = {
  submissionId: string;
  address: string;
};

// Re-reads the submission's CURRENT address inside a short transaction and
// only upserts the coastal-zone fact if it still matches the address this
// GIS result was actually resolved for — discards a stale result silently
// otherwise (see this module's header comment). Never re-creates a fact row
// that a concurrent address-change transaction has already deleted for a
// NEWER address: if the address no longer matches, this function returns
// without touching the child table at all.
async function persistCoastalZoneFact(
  submissionId: string,
  address: string,
  coastalZoneFact: NonNullable<SubmissionResolutionOutcome["coastalZoneFact"]>
): Promise<void> {
  try {
    await db.$transaction(async (tx: Prisma.TransactionClient) => {
      const current = await tx.submission.findUnique({
        where: { id: submissionId },
        select: { address: true },
      });
      if (!current || current.address !== address) return;

      await tx.submissionApplicabilityFact.upsert({
        where: { submissionId_factKey: { submissionId, factKey: "coastal-zone" } },
        create: {
          submissionId,
          factKey: "coastal-zone",
          factValue: coastalZoneFact.factValue,
          source: coastalZoneFact.source,
        },
        update: {
          factValue: coastalZoneFact.factValue,
          source: coastalZoneFact.source,
        },
      });
    });
  } catch {
    // Best-effort enrichment only — a failure to persist the coastal-zone
    // fact must never surface as a submission-save failure.
  }
}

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

  // UNKNOWN/ERROR (outcome.coastalZoneFact absent) writes nothing — no
  // stored "UNKNOWN" is ever persisted (see lib/geo/applicability-facts.ts).
  if (outcome.coastalZoneFact) {
    await persistCoastalZoneFact(submissionId, address, outcome.coastalZoneFact);
  }
}
