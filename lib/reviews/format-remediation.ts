import type { IssueRemediation, RemediationActionType } from "@/lib/ai/reviewer";

// ---------------------------------------------------------------------------
// parseRemediation — defensive read-side reconstruction of a ReviewIssue's
// stored remediationActionType/remediationAction/remediationTarget columns
// (prisma/schema.prisma) back into an IssueRemediation | null domain value.
//
// All-null (remediationActionType, remediationAction, remediationTarget all
// null) reconstructs to `null` — this is both the shape for a genuine
// `remediation: null` result and every historical row created before these
// columns existed (no backfill, no inference).
//
// A partial/corrupt combination — e.g. remediationActionType set but
// remediationAction null, or an actionType value outside the current
// taxonomy — reconstructs to `null` rather than inventing a missing action
// string or a synthetic default. This mirrors this codebase's existing
// read-side conservatism (see parseEvidenceItems() in format-evidence.ts:
// malformed/unexpected data is dropped, never repaired). Losing one
// historical row's remediation display is the safe outcome; fabricating
// placeholder text is not.
// ---------------------------------------------------------------------------

const VALID_ACTION_TYPES = new Set<string>([
  "UPLOAD_DOCUMENT",
  "REVISE_DOCUMENT",
  "PROVIDE_INFORMATION",
  "RESOLVE_WITH_AHJ",
  "NO_ACTION",
]);

export type PersistedRemediation = {
  remediationActionType: string | null;
  remediationAction: string | null;
  remediationTarget: string | null;
};

export function parseRemediation(row: PersistedRemediation): IssueRemediation | null {
  const { remediationActionType, remediationAction, remediationTarget } = row;

  if (remediationActionType === null && remediationAction === null && remediationTarget === null) {
    return null;
  }

  if (!remediationActionType || !VALID_ACTION_TYPES.has(remediationActionType)) return null;
  if (!remediationAction || !remediationAction.trim()) return null;

  const actionType = remediationActionType as RemediationActionType;
  const action = remediationAction.trim();

  return remediationTarget && remediationTarget.trim()
    ? { actionType, action, target: remediationTarget.trim() }
    : { actionType, action };
}
