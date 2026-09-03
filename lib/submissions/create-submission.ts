// ---------------------------------------------------------------------------
// Submission create persistence (Commit 2). Extracted from
// app/(dashboard)/submissions/new/actions.ts so the lifecycle — save first,
// then best-effort jurisdiction-resolution enrichment — is unit-testable
// (this repo's vitest config only globs lib/**/__tests__/**, not app/**).
//
// Database save is primary; jurisdiction resolution is best-effort
// enrichment attempted only after the create has already succeeded. A
// Census outage/no-match/error can never make this fail — see
// applySubmissionJurisdictionResolution().
//
// CreateSubmissionData deliberately excludes resolvedJurisdictionId /
// resolutionStatus / resolutionSource — those columns default UNRESOLVED/
// null at creation and are only ever written by
// applySubmissionJurisdictionResolution() below. The db.submission.create()
// call also explicit-lists every field (never spreads the input object),
// so even a caller that mistakenly forwards extra properties can never leak
// them into the write.
// ---------------------------------------------------------------------------

import { db } from "@/lib/db";
import type { PermitType, ProjectType } from "@prisma/client";
import { applySubmissionJurisdictionResolution } from "./apply-jurisdiction-resolution";

export type CreateSubmissionData = {
  workspaceId: string;
  title: string;
  address: string;
  jurisdiction: string;
  permitType: PermitType;
  projectType: ProjectType;
  scopeOfWork: string;
  reviewContext: string | null;
};

export async function createSubmissionRecord(data: CreateSubmissionData): Promise<{ id: string }> {
  const submission = await db.submission.create({
    data: {
      workspaceId: data.workspaceId,
      title: data.title,
      address: data.address,
      jurisdiction: data.jurisdiction,
      permitType: data.permitType,
      projectType: data.projectType,
      scopeOfWork: data.scopeOfWork,
      reviewContext: data.reviewContext,
    },
    select: { id: true },
  });

  await applySubmissionJurisdictionResolution({ submissionId: submission.id, address: data.address });

  return { id: submission.id };
}
