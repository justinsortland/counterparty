// ---------------------------------------------------------------------------
// Submission edit persistence (Commit 2). Extracted from
// app/(dashboard)/submissions/[id]/edit/actions.ts for the same testability
// reason as create-submission.ts.
//
// Address-change invalidation: when data.address differs from
// previousAddress (the address value already persisted on the row, read by
// the caller before this update), the resolution fields are reset to
// UNRESOLVED/null in the SAME update call that saves the new address — an
// old (possibly USER_CONFIRMED, once Commit 3 exists) resolution can never
// survive an address change. Jurisdiction resolution is then re-attempted
// for the new address only after this update has already committed; a
// Census failure never blocks or rolls back the address save.
//
// When the address is unchanged (including when only the legacy free-text
// `jurisdiction` field, title, permit/project type, scope, or review
// context changed), resolution fields are left untouched and Census is
// never called.
//
// UpdateSubmissionData deliberately excludes resolvedJurisdictionId /
// resolutionStatus / resolutionSource — the db.submission.update() call
// explicit-lists every field (never spreads the input object), so a caller
// that mistakenly forwards extra properties can never leak them into the
// write.
// ---------------------------------------------------------------------------

import { db } from "@/lib/db";
import type { PermitType, ProjectType } from "@prisma/client";
import { resolutionInvalidationForAddressChange } from "@/lib/geo/resolution";
import { applySubmissionJurisdictionResolution } from "./apply-jurisdiction-resolution";

export type UpdateSubmissionData = {
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  scopeOfWork: string;
  reviewContext: string | null;
};

export type UpdateSubmissionRecordParams = {
  submissionId: string;
  previousAddress: string;
  data: UpdateSubmissionData;
};

export async function updateSubmissionRecord(params: UpdateSubmissionRecordParams): Promise<void> {
  const { submissionId, previousAddress, data } = params;
  const addressChanged = data.address !== previousAddress;

  await db.submission.update({
    where: { id: submissionId },
    data: {
      title: data.title,
      address: data.address,
      jurisdiction: data.jurisdiction,
      permitType: data.permitType,
      projectType: data.projectType,
      scopeOfWork: data.scopeOfWork,
      reviewContext: data.reviewContext,
      ...(addressChanged ? resolutionInvalidationForAddressChange() : {}),
    },
  });

  if (addressChanged) {
    await applySubmissionJurisdictionResolution({ submissionId, address: data.address });
  }
}
