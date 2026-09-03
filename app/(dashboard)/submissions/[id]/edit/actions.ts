"use server";

import { redirect } from "next/navigation";
import { PermitType, ProjectType } from "@prisma/client";
import { createClient } from "@/lib/supabase/server";
import { getWorkspaceId } from "@/lib/workspace";
import { db } from "@/lib/db";
import { updateSubmissionRecord } from "@/lib/submissions/update-submission";
import type { SubmissionFieldErrors } from "../../_components/submission-fields";

type FormErrors = SubmissionFieldErrors & { form?: string };

type SubmittedValues = {
  title: string;
  address: string;
  jurisdiction: string;
  permitType: string;
  projectType: string;
  scopeOfWork: string;
  reviewContext: string;
};

export type UpdateSubmissionState = { errors: FormErrors; values: SubmittedValues } | null;

const VALID_PERMIT_TYPES = Object.values(PermitType);
const VALID_PROJECT_TYPES = Object.values(ProjectType);

export async function updateSubmission(
  _prevState: UpdateSubmissionState,
  formData: FormData
): Promise<UpdateSubmissionState> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const workspaceId = await getWorkspaceId(user.id);

  const submissionId = (formData.get("submissionId") as string)?.trim();
  if (!submissionId) return { errors: { form: "Missing submission ID." }, values: { title: "", address: "", jurisdiction: "", permitType: "", projectType: "", scopeOfWork: "", reviewContext: "" } };
  const rawReturnTo = (formData.get("returnTo") as string | null)?.trim();
  const returnTo = /^\/submissions(\?.*)?$/.test(rawReturnTo ?? "") ? rawReturnTo : undefined;

  const existing = await db.submission.findFirst({
    where: { id: submissionId, workspaceId },
    select: { id: true, address: true },
  });
  if (!existing) return { errors: { form: "Submission not found." }, values: { title: "", address: "", jurisdiction: "", permitType: "", projectType: "", scopeOfWork: "", reviewContext: "" } };

  const title = (formData.get("title") as string)?.trim();
  const address = (formData.get("address") as string)?.trim();
  const jurisdiction = (formData.get("jurisdiction") as string)?.trim();
  const permitType = formData.get("permitType") as PermitType;
  const projectType = formData.get("projectType") as ProjectType;
  const scopeOfWork = (formData.get("scopeOfWork") as string)?.trim();
  const reviewContext =
    (formData.get("reviewContext") as string)?.trim() || null;

  const values: SubmittedValues = {
    title: title ?? "",
    address: address ?? "",
    jurisdiction: jurisdiction ?? "",
    permitType: (permitType as string) ?? "",
    projectType: (projectType as string) ?? "",
    scopeOfWork: scopeOfWork ?? "",
    reviewContext: reviewContext ?? "",
  };

  const errors: FormErrors = {};

  if (!title) errors.title = "Title is required.";
  if (!address) errors.address = "Address is required.";
  if (!jurisdiction) errors.jurisdiction = "Jurisdiction is required.";
  if (!permitType || !VALID_PERMIT_TYPES.includes(permitType))
    errors.permitType = "Permit type is required.";
  if (!projectType || !VALID_PROJECT_TYPES.includes(projectType))
    errors.projectType = "Project type is required.";
  if (!scopeOfWork) errors.scopeOfWork = "Scope of work is required.";

  if (Object.keys(errors).length > 0) return { errors, values };

  try {
    await updateSubmissionRecord({
      submissionId,
      previousAddress: existing.address,
      data: { title, address, jurisdiction, permitType, projectType, scopeOfWork, reviewContext },
    });
  } catch {
    return { errors: { form: "Something went wrong. Please try again." }, values };
  }

  const detailUrl = `/submissions/${submissionId}${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`;
  redirect(detailUrl);
}
