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

// ---------------------------------------------------------------------------
// formatRemediationForDisplay — pure display formatting for an already-parsed
// IssueRemediation, shared by the submission detail page and the printable
// report so both surfaces render identical wording. REMEDIATION_HEADING is
// the single source of truth for the "What to do next" heading text.
//
// `label` is a small, restrained user-facing mapping from actionType to
// plain language (ACTION_TYPE_LABELS below) — this is the ONLY place a raw
// actionType enum value is allowed to influence display text; the enum
// itself is never rendered. This function only ever receives an
// already-validated IssueRemediation (produced by validateRemediation() in
// lib/ai/reviewer.ts at write time, or parseRemediation() above at read
// time) — never a raw/untrusted DB value directly — so every actionType it
// sees is guaranteed to be a real key of ACTION_TYPE_LABELS.
//
// `target` is surfaced ONLY for actionType UPLOAD_DOCUMENT: that is the one
// actionType whose target is hard-validated against the submission's
// currently-missing-document set (validateRemediation() in
// lib/ai/reviewer.ts). A target on any other actionType is unvalidated
// free-form model text, not trusted document metadata, so it is
// deliberately never rendered here. Even for UPLOAD_DOCUMENT, a target
// already restated (case-insensitively) inside `action` is dropped to avoid
// a redundant second line — a simple substring check, not NLP, so it will
// not catch every paraphrase, but it will never invent or alter the target
// text itself.
// ---------------------------------------------------------------------------

export const REMEDIATION_HEADING = "What to do next";

const ACTION_TYPE_LABELS: Record<RemediationActionType, string> = {
  UPLOAD_DOCUMENT: "Upload document",
  REVISE_DOCUMENT: "Revise document",
  PROVIDE_INFORMATION: "Provide information",
  RESOLVE_WITH_AHJ: "Confirm with AHJ",
  NO_ACTION: "Informational",
};

export type FormattedRemediation = {
  label: string;
  action: string;
  target?: string;
};

export function formatRemediationForDisplay(
  remediation: IssueRemediation | null
): FormattedRemediation | null {
  if (!remediation) return null;

  const { actionType, action, target } = remediation;
  const label = ACTION_TYPE_LABELS[actionType];

  const showTarget =
    actionType === "UPLOAD_DOCUMENT" &&
    !!target &&
    !action.toLowerCase().includes(target.toLowerCase());

  return showTarget ? { label, action, target } : { label, action };
}
