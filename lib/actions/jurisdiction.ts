"use server";

import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceId } from "@/lib/workspace";
import { confirmSubmissionJurisdiction } from "@/lib/submissions/confirm-jurisdiction";

// Thin server-action wrapper (auth + redirect only) over
// confirmSubmissionJurisdiction() — same split as
// app/(dashboard)/submissions/[id]/edit/actions.ts's updateSubmission()
// around updateSubmissionRecord(). The client submits only the submission
// id; it can never supply a trusted JurisdictionId to write.
export async function confirmJurisdiction(formData: FormData): Promise<void> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const workspaceId = await getWorkspaceId(user.id);
  const submissionId = (formData.get("submissionId") as string)?.trim();
  if (!submissionId) redirect("/submissions");

  const result = await confirmSubmissionJurisdiction({ submissionId, workspaceId });

  if (result.status === "NOT_FOUND") redirect("/submissions");
  if (result.status !== "CONFIRMED") {
    redirect(`/submissions/${submissionId}?confirm_error=1`);
  }

  redirect(`/submissions/${submissionId}`);
}
