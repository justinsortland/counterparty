"use client";

import { useFormStatus } from "react-dom";

// Disables the button while confirmJurisdiction() is in flight — same
// pattern as RequestReviewButton / UploadButton in this directory. Without
// this guard a double submit (double-click, Enter+click, etc.) can fire two
// confirmJurisdiction() invocations for the same submission; the first
// succeeds and persists USER_CONFIRMED, but the second reads a
// no-longer-RESOLVED row and redirects with confirm_error=1, which can land
// after the first's success redirect and show a false-positive error banner
// despite the confirmation having already succeeded.
export function ConfirmAuthorityButton() {
  const { pending } = useFormStatus();

  return (
    <button
      type="submit"
      disabled={pending}
      className="text-xs font-medium text-zinc-700 underline underline-offset-2 hover:text-zinc-900 disabled:opacity-50 disabled:cursor-not-allowed"
    >
      {pending ? "Confirming…" : "Confirm authority"}
    </button>
  );
}
