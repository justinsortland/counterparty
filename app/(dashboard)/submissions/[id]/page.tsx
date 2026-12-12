import Link from "next/link";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { bootstrapWorkspace } from "@/lib/bootstrap";
import { db } from "@/lib/db";
import { requestReview } from "@/lib/actions/review";
import { uploadArtifact, deleteArtifact, labelArtifact } from "@/lib/actions/artifact";
import { confirmJurisdiction } from "@/lib/actions/jurisdiction";
import { buttonVariants } from "@/lib/button-variants";
import { UploadButton } from "./_components/upload-button";
import { ConfirmAuthorityButton } from "./_components/confirm-authority-button";
import { LabelSelect } from "./_components/label-select";
import { DeleteButton } from "../_components/delete-button";
import { DuplicateButton } from "../_components/duplicate-button";
import { SaveTemplateButton } from "./_components/save-template-button";
import { RequestReviewButton } from "./_components/request-review-button";
import { ReviewJobStatusView } from "./_components/review-job-status";
import { selectProfile } from "@/lib/ai/review-profiles";
import { SubmissionDetailView } from "@/components/submissions/submission-detail-view";

// ---------------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------------

async function getSubmission(id: string, workspaceId: string) {
  return db.submission.findFirst({
    where: { id, workspaceId },
    select: {
      id: true,
      title: true,
      address: true,
      jurisdiction: true,
      permitType: true,
      projectType: true,
      scopeOfWork: true,
      reviewContext: true,
      status: true,
      resolvedJurisdictionId: true,
      resolutionStatus: true,
      resolutionSource: true,
      createdAt: true,
      updatedAt: true,
      // Server-controlled geographic applicability facts (Commit 3 —
      // Coastal Zone gating closeout) — absence of a "coastal-zone" row is
      // the trusted UNKNOWN signal, never fabricated (see
      // lib/geo/applicability-facts.ts's getCoastalZoneStatus()).
      applicabilityFacts: {
        select: { factKey: true, factValue: true, source: true },
      },
      artifacts: {
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          fileName: true,
          mimeType: true,
          sizeBytes: true,
          storagePath: true,
          documentLabel: true,
          createdAt: true,
        },
      },
      reviews: {
        orderBy: { createdAt: "desc" },
        select: {
          id: true,
          revisionNumber: true,
          verdict: true,
          summary: true,
          missingDocs: true,
          snapshotArtifacts: true,
          modelVersion: true,
          promptVersion: true,
          reviewProfileId: true,
          reviewProfileVersion: true,
          createdAt: true,
          // Authoritative multi-pack provenance (multi-pack provenance
          // milestone) — ordered explicitly by `position` at the query
          // level, never relying on relation insertion order. See
          // lib/reviews/format-review-provenance.ts's formatRulePacksLabel()
          // for how this drives the "Rule packs" metadata line below; the
          // legacy singular rulePackId/rulePackVersion mirror is
          // deliberately NOT read here.
          rulePacks: {
            orderBy: { position: "asc" },
            select: { rulePackId: true, rulePackVersion: true, position: true },
          },
          issues: {
            orderBy: { severity: "asc" },
            select: {
              id: true,
              severity: true,
              category: true,
              description: true,
              codeReference: true,
              evidence: true,
              remediationActionType: true,
              remediationAction: true,
              remediationTarget: true,
            },
          },
        },
      },
      reviewJobs: {
        orderBy: { createdAt: "desc" },
        take: 1,
        select: { id: true, status: true },
      },
    },
  });
}

// Reduces the latest ReviewJob (if any) down to what the page cares about:
// the active job's id + status, or null when there is no job at all or the
// latest one is already in a terminal state (SUCCEEDED/FAILED/DEAD_LETTER).
// This is a plain, static reduction on server-rendered data — it does not
// poll. When non-null, the page mounts the client-side polling component
// (ReviewJobStatusView) for that specific job; otherwise nothing polls.
function getActiveReviewJob(
  reviewJobs: { id: string; status: string }[]
): { id: string; status: "QUEUED" | "RUNNING" } | null {
  const latest = reviewJobs[0];
  if (latest?.status === "QUEUED" || latest?.status === "RUNNING") {
    return { id: latest.id, status: latest.status };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Not found
// ---------------------------------------------------------------------------

function NotFound() {
  return (
    <div className="px-4 py-6 sm:p-8">
      <Link
        href="/submissions"
        className="tap-target text-sm text-zinc-600 hover:text-zinc-900"
      >
        ← Submissions
      </Link>
      <div className="mt-16 flex flex-col items-center text-center">
        <p className="text-sm font-medium text-zinc-900">Submission not found</p>
        <p className="mt-1 text-sm text-zinc-600">
          This submission doesn&apos;t exist or you don&apos;t have access to it.
        </p>
        <Link
          href="/submissions"
          className="mt-4 text-sm text-zinc-600 underline underline-offset-4 hover:text-zinc-900"
        >
          View all submissions
        </Link>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function SubmissionDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    review_error?: string;
    upload_error?: string;
    confirm_error?: string;
    returnTo?: string;
  }>;
}) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { id } = await params;
  const { review_error, upload_error, confirm_error, returnTo: rawReturnTo } = await searchParams;
  const backUrl = /^\/submissions(\?.*)?$/.test(rawReturnTo ?? "") ? rawReturnTo! : "/submissions";
  const workspaceId = await bootstrapWorkspace(user.id, user.email!, user.user_metadata?.name);
  const submission = await getSubmission(id, workspaceId);

  if (!submission) return <NotFound />;

  const profile = selectProfile(submission.permitType, submission.projectType);
  const activeJob = getActiveReviewJob(submission.reviewJobs);
  // Fresh per server render: a page refresh gets a new token (harmless — the
  // active-job precheck in requestReview() still prevents a duplicate active
  // job), while a genuinely new render after the job reaches a terminal
  // state naturally gets a new token for a legitimate new review.
  const idempotencyToken = crypto.randomUUID();

  // Generate signed download URLs for artifacts (1-hour expiry)
  const adminClient = createAdminClient();
  const attachments = await Promise.all(
    submission.artifacts.map(async (a) => {
      const { data } = await adminClient.storage
        .from("artifacts")
        .createSignedUrl(a.storagePath, 3600);
      return { ...a, href: data?.signedUrl ?? null };
    })
  );

  return (
    <SubmissionDetailView
      submission={submission}
      attachments={attachments}
      profile={profile}
      backUrl={backUrl}
      leadingActions={
        <>
          <Link
            href={`/submissions/${submission.id}/edit?returnTo=${encodeURIComponent(backUrl)}`}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            Edit
          </Link>
          <DuplicateButton submissionId={submission.id} />
          <SaveTemplateButton
            submissionId={submission.id}
            defaultName={submission.title}
          />
        </>
      }
      trailingActions={
        <DeleteButton submissionId={submission.id} title={submission.title} />
      }
      jurisdictionNotice={
        confirm_error === "1" && (
          <div className="py-3 border-b border-zinc-100">
            <p className="rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
              Could not confirm this authority — the submission may have changed. Refresh and try again.
            </p>
          </div>
        )
      }
      confirmAuthorityAction={
        <form action={confirmJurisdiction} className="mt-2 flex flex-wrap items-center gap-2">
          <input type="hidden" name="submissionId" value={submission.id} />
          <ConfirmAuthorityButton />
          <span className="text-xs text-zinc-600">
            Not correct? Edit the project address or leave this authority unconfirmed.
          </span>
        </form>
      }
      attachmentControls={
        <>
          {upload_error && (
            <p className="mb-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
              Upload failed. Check that the file is valid and try again.
            </p>
          )}
          <form action={uploadArtifact} className="flex flex-wrap items-center gap-3">
            <input type="hidden" name="submissionId" value={submission.id} />
            <input
              type="file"
              name="file"
              aria-label="Choose a file to attach"
              className="min-w-0 max-w-full text-sm text-zinc-600 file:mr-3 file:rounded-md file:border-0 file:bg-zinc-100 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-zinc-700 hover:file:bg-zinc-200"
            />
            <UploadButton />
          </form>
        </>
      }
      renderAttachmentActions={(a) => (
        <>
          <form action={labelArtifact} className="shrink-0">
            <input type="hidden" name="artifactId" value={a.id} />
            <input type="hidden" name="submissionId" value={submission.id} />
            <LabelSelect
              aria-label={`Document type for ${a.fileName}`}
              name="documentLabel"
              defaultValue={a.documentLabel ?? ""}
              className="rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs text-zinc-700 outline-none focus:border-ring focus:ring-2 focus:ring-ring max-w-52 pointer-coarse:min-h-11"
            >
              <option value="">(unlabeled)</option>
              {profile.requiredDocuments.map((doc) => (
                <option key={doc} value={doc}>
                  {doc}
                </option>
              ))}
              <option value="Other">Other</option>
            </LabelSelect>
          </form>
          <form action={deleteArtifact} className="shrink-0 pt-0.5">
            <input type="hidden" name="artifactId" value={a.id} />
            <input type="hidden" name="submissionId" value={submission.id} />
            <button
              type="submit"
              aria-label={`Remove ${a.fileName}`}
              className="tap-target text-xs text-red-700 hover:text-red-900 disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Remove
            </button>
          </form>
        </>
      )}
      reviewControls={
        <>
          {review_error && (
            <p className="mb-3 rounded-lg border border-red-100 bg-red-50 px-3 py-2 text-xs text-red-700">
              Review failed. Check server logs for details.
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <form action={requestReview}>
              <input type="hidden" name="submissionId" value={submission.id} />
              <input type="hidden" name="idempotencyToken" value={idempotencyToken} />
              <RequestReviewButton disabled={activeJob !== null} />
            </form>
            {activeJob && (
              <ReviewJobStatusView
                submissionId={submission.id}
                jobId={activeJob.id}
                initialStatus={activeJob.status}
              />
            )}
          </div>
        </>
      }
    />
  );
}
