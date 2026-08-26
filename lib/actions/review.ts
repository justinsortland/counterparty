"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceId } from "@/lib/workspace";
import { db } from "@/lib/db";
import { enqueueReviewJob } from "@/lib/jobs/review-jobs";
import type { ReviewJobStatus } from "@prisma/client";
import type { ReviewJobStatusValue } from "@/lib/reviews/poll-status";

// ---------------------------------------------------------------------------
// Active-job lookup
//
// Read-only helper used by requestReview()'s active-job precheck below (and
// available to any other page-data-loading code that needs to distinguish
// QUEUED / RUNNING / no active job for a submission). This is NOT a
// client-callable endpoint and does not poll — callers invoke it once per
// server render/action.
// ---------------------------------------------------------------------------

export type ActiveReviewJobStatus = Extract<ReviewJobStatus, "QUEUED" | "RUNNING">;

export async function getActiveReviewJobStatus(
  submissionId: string,
  workspaceId: string
): Promise<ActiveReviewJobStatus | null> {
  const job = await db.reviewJob.findFirst({
    where: {
      submissionId,
      submission: { workspaceId },
      status: { in: ["QUEUED", "RUNNING"] },
    },
    orderBy: { createdAt: "desc" },
    select: { status: true },
  });
  return (job?.status as ActiveReviewJobStatus | undefined) ?? null;
}

// ---------------------------------------------------------------------------
// Job-status read for client-side polling
//
// A client-callable server action (invoked directly, not as a form action —
// same convention as e.g. lib/actions/submission.ts's deleteSubmissions())
// used by the review-job-status polling component. Read-only, and
// deliberately returns only the fields the UI needs to render — never
// lastError, lockedBy, lockedAt, attempts, or timestamps, since those can
// carry queue-internal or model-error detail that shouldn't reach the
// browser.
//
// Cross-workspace / not-found safety: if the caller isn't authenticated, the
// job doesn't exist, the job doesn't belong to the given submission, or the
// submission doesn't belong to the caller's workspace, this returns null in
// every case — the response shape never distinguishes "doesn't exist" from
// "exists but isn't yours". Unlike requestReview() (a form action), this
// does not redirect on missing auth: it's a background poll, and forcing an
// unexpected client-side navigation on a transient auth hiccup would be
// worse UX than just returning null and letting the poll retry.
// ---------------------------------------------------------------------------

export type ReviewJobStatusResult = { id: string; status: ReviewJobStatusValue } | null;

export async function getReviewJobStatus(
  submissionId: string,
  jobId: string
): Promise<ReviewJobStatusResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;

  const workspaceId = await getWorkspaceId(user.id);

  const job = await db.reviewJob.findFirst({
    where: {
      id: jobId,
      submissionId,
      submission: { workspaceId },
    },
    select: { id: true, status: true },
  });

  return job ?? null;
}

export async function requestReview(formData: FormData): Promise<void> {
  let submissionId: string | undefined;

  try {
    // ── Auth
    const supabase = await createClient();
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) redirect("/login");

    // ── Workspace
    const workspaceId = await getWorkspaceId(user.id);

    // ── Form data
    const rawId = (formData.get("submissionId") as string)?.trim();
    if (!rawId) throw new Error("Missing submissionId");
    submissionId = rawId; // assign outer let for catch-block redirect

    const idempotencyToken = (formData.get("idempotencyToken") as string)?.trim();
    if (!idempotencyToken) throw new Error("Missing idempotencyToken");

    // ── Ownership check
    const submission = await db.submission.findFirst({
      where: { id: rawId, workspaceId },
      select: { id: true },
    });
    if (!submission) throw new Error("Submission not found");

    // ── Idempotent enqueue: skip if a job is already queued/running
    const activeStatus = await getActiveReviewJobStatus(rawId, workspaceId);
    if (!activeStatus) {
      await enqueueReviewJob(rawId, `review:${rawId}:${idempotencyToken}`);
    }
  } catch (err) {
    console.error("[review] ── ERROR ──");
    console.error(err);
    // Redirect back with an error flag so the UI can surface it rather than
    // failing silently. Only possible if we got far enough to have submissionId.
    if (submissionId) {
      redirect(`/submissions/${submissionId}?review_error=1`);
    }
    throw err;
  }

  redirect(`/submissions/${submissionId}`);
}
