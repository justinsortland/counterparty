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
// Address-change invalidation also deletes ALL SubmissionApplicabilityFact
// rows (lib/geo/applicability-facts.ts) for this Submission — a fact
// resolved for the OLD address (e.g. coastal-zone) must never be attributed
// to the new one. Since this is now a cross-table write, it's wrapped in a
// db.$transaction() (mirroring lib/reviews/persist-review.ts's existing
// $transaction(callback) pattern) alongside the same submission.update()
// that resets resolution fields, rather than two independent writes: either
// both the address/resolution-reset update and the fact deletion commit
// together, or neither does. No stored "UNKNOWN" is ever written — rows are
// deleted outright, so absence (UNKNOWN) is the natural resulting state.
//
// When the address is unchanged (including when only the legacy free-text
// `jurisdiction` field, title, permit/project type, scope, or review
// context changed), resolution fields AND applicability fact rows are left
// untouched — no transaction, no deletion, Census is never called.
//
// UpdateSubmissionData deliberately excludes resolvedJurisdictionId /
// resolutionStatus / resolutionSource / any applicability-fact fields — the
// submission.update() call explicit-lists every field (never spreads the
// input object), so a caller that mistakenly forwards extra properties can
// never leak them into the write.
// ---------------------------------------------------------------------------

import { db } from "@/lib/db";
import type { PermitType, ProjectType, Prisma } from "@prisma/client";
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

  const submissionData = {
    title: data.title,
    address: data.address,
    jurisdiction: data.jurisdiction,
    permitType: data.permitType,
    projectType: data.projectType,
    scopeOfWork: data.scopeOfWork,
    reviewContext: data.reviewContext,
    ...(addressChanged ? resolutionInvalidationForAddressChange() : {}),
  };

  if (addressChanged) {
    // Cross-table atomic write: the address/resolution-reset update and the
    // stale applicability-fact deletion commit together, or neither does.
    await db.$transaction(async (tx: Prisma.TransactionClient) => {
      await tx.submission.update({ where: { id: submissionId }, data: submissionData });
      await tx.submissionApplicabilityFact.deleteMany({ where: { submissionId } });
    });
  } else {
    await db.submission.update({ where: { id: submissionId }, data: submissionData });
  }

  if (addressChanged) {
    await applySubmissionJurisdictionResolution({ submissionId, address: data.address });
  }
}
